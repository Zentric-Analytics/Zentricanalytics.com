import { expect, it, vi } from "vitest";

const helperPath = new URL("../scripts/hr-staging-legacy-counter-fence.mjs", import.meta.url).href;
const { assertSharedStagingDatabase, installStagingLegacyCounterFence, verifyStagingLegacyCounterFence } = await import(helperPath);

const tables = ["HrRecruitmentNumberSequence", "HrVacancyNumberSequence"];
const staging = {
  HR_STAGING_RELEASE_PHASE: "shared-default",
  HR_RELEASE_EXECUTION_CONFIRM: "apply-approved-release",
  APP_ENV: "staging",
  RENDER: "true",
  IS_PULL_REQUEST: "false",
  RENDER_SERVICE_ID: "srv-d8s6ovvavr4c73fctksg",
  RENDER_SERVICE_TYPE: "web",
  RENDER_GIT_BRANCH: "dev",
  RENDER_GIT_REPO_SLUG: "Zentric-Analytics/Zentricanalytics.com",
  APPLICATION_BASE_URL: "https://staging.zentricanalytics.com",
  DATABASE_URL: "postgresql://stage_default:synthetic@dpg-d8s9itj6sc1c73c6vsl0-a/zentric_analytics_staging?schema=public",
};

function database({
  identity = true, clients = [true, true, true], prepared = [true, true, true],
  tableRows = tables.map((name) => ({ name, valid: true })),
  exists = false, badCatalog = false, partialCatalog = false,
}: {
  identity?: boolean;
  clients?: readonly unknown[];
  prepared?: readonly unknown[];
  tableRows?: readonly { name: string; valid: boolean }[];
  exists?: boolean;
  badCatalog?: boolean;
  partialCatalog?: boolean;
} = {}) {
  const calls: string[] = [];
  const lifecycle: string[] = [];
  const transactions: object[] = [];
  let installed = exists;
  let clientCheck = 0;
  const $executeRawUnsafe = vi.fn(async (sql: string) => {
    calls.push(sql);
    if (sql.includes("ENABLE ALWAYS TRIGGER") && sql.includes(tables[1])) installed = true;
    return 0;
  });
  const $queryRawUnsafe = vi.fn(async (sql: string, ..._args: unknown[]) => {
    calls.push(sql);
    if (sql.includes("pg_catalog.pg_database")) return [{ valid: identity }];
    if (sql.includes("pg_stat_clear_snapshot")) return [{ cleared: false }];
    if (sql.includes("pg_stat_activity")) {
      const index = clientCheck++;
      return [{ clients_clear: clients[index], prepared_clear: prepared[index] }];
    }
    if (sql.includes("pg_catalog.pg_inherits")) return tableRows;
    if (sql.includes("pg_catalog.pg_proc p") && sql.includes("pronargdefaults")) {
      return installed ? [{ exact: !badCatalog }] : [];
    }
    if (sql.includes("pg_catalog.pg_trigger t")) {
      return installed ? tables.slice(0, partialCatalog ? 1 : undefined).map((name) => ({ name, exact: true })) : [];
    }
    throw new Error("Unexpected query");
  });
  const tx = { $executeRawUnsafe, $queryRawUnsafe };
  const $transaction = vi.fn(async (action: (transaction: typeof tx) => Promise<unknown>, _options: unknown) => {
    const current = { ...tx };
    transactions.push(current);
    lifecycle.push("begin");
    try {
      return await action(current);
    } finally {
      lifecycle.push("settled");
    }
  });
  const $disconnect = vi.fn(async () => { lifecycle.push("disconnect"); });
  return { $transaction, $disconnect, $executeRawUnsafe, $queryRawUnsafe, calls, lifecycle, transactions };
}

it.each([
  { APP_ENV: "production" },
  { IS_PULL_REQUEST: "true" },
  { HR_STAGING_RELEASE_PHASE: "maintenance" },
  { HR_RELEASE_EXECUTION_CONFIRM: "" },
  { DATABASE_URL: staging.DATABASE_URL.replace("-a/", "-a.oregon-postgres.render.com/") },
  { DATABASE_URL: staging.DATABASE_URL.replace("-a/", "-a:6432/") },
  { DATABASE_URL: `${staging.DATABASE_URL}&pgbouncer=true` },
  { DATABASE_URL: staging.DATABASE_URL.replace("schema=public", "schema=unrelated") },
])("blocks a wrong execution target before calling Prisma (%j)", async (override) => {
  const db = database();
  await expect(installStagingLegacyCounterFence(db, { ...staging, ...override })).rejects.toThrow("Release staging counter fence");
  expect(db.$transaction).not.toHaveBeenCalled();
});

it("checks the live owner, both tables and session clearance before creating an atomic fence", async () => {
  const db = database();
  await expect(installStagingLegacyCounterFence(db, staging)).resolves.toEqual({ installed: true, verifiedTables: 2 });
  expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "ReadCommitted", maxWait: 2_000, timeout: 20_000 });
  expect(db.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining("session_user = $2"), "zentric_analytics_staging", "stage_default");
  const ddl = db.$executeRawUnsafe.mock.calls.map(([sql]) => sql);
  expect(ddl[2]).toBe('LOCK TABLE public."HrRecruitmentNumberSequence", public."HrVacancyNumberSequence" IN SHARE ROW EXCLUSIVE MODE');
  expect(ddl[3]).toContain("SECURITY INVOKER PARALLEL UNSAFE SET search_path TO pg_catalog");
  expect(ddl[4]).toContain("REVOKE EXECUTE ON FUNCTION");
  for (const name of tables) {
    expect(ddl).toContainEqual(expect.stringMatching(new RegExp(`BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE\\s+ON public\\."${name}" FOR EACH STATEMENT`)));
    expect(ddl).toContainEqual(expect.stringContaining(`ALTER TABLE public."${name}" ENABLE ALWAYS TRIGGER`));
  }
  const triggerChecks = db.calls.filter((sql) => sql.includes("pg_catalog.pg_trigger"));
  expect(triggerChecks).toHaveLength(2);
  expect(triggerChecks[0]).toContain("t.tgenabled = 'A' AND t.tgtype = $4");
  expect(db.calls.filter((sql) => sql.includes("pg_stat_clear_snapshot"))).toHaveLength(3);
  expect(db.calls.at(-1)).toContain("pg_catalog.pg_prepared_xacts");
});

it("checks the approved owner session before ledger reads in a separate read-only transaction", async () => {
  const validated = database();
  await expect(assertSharedStagingDatabase(validated, staging)).resolves.toBeUndefined();
  expect(validated.calls[0]).toBe("SET TRANSACTION READ ONLY");
  expect(validated.$executeRawUnsafe.mock.calls).toHaveLength(2);
  expect(validated.$queryRawUnsafe).toHaveBeenCalledOnce();
  await expect(assertSharedStagingDatabase(database({ identity: false }), staging)).rejects.toThrow("ownership is unverified");
});

it("accepts the exact existing pair without replacing any object", async () => {
  const db = database({ exists: true });
  await expect(installStagingLegacyCounterFence(db, staging)).resolves.toEqual({ installed: false, verifiedTables: 2 });
  expect(db.$executeRawUnsafe.mock.calls).toHaveLength(3);
  expect(db.calls.at(-1)).toContain("pg_stat_activity");
});

it.each([
  [{ identity: false }, "ownership is unverified"],
  [{ tableRows: [{ name: tables[0], valid: true }] }, "table catalog differs"],
  [{ clients: [false] }, "another client or prepared transaction"],
  [{ clients: [true, false] }, "another client or prepared transaction"],
  [{ exists: true, badCatalog: true }, "unexpected objects"],
  [{ exists: true, partialCatalog: true }, "unexpected objects"],
] as const)("fails closed before creating database objects when metadata differs (%j)", async (options, message) => {
  const db = database({ ...options });
  await expect(installStagingLegacyCounterFence(db, staging)).rejects.toThrow(message);
  expect(db.$executeRawUnsafe.mock.calls.flat()).not.toContainEqual(expect.stringMatching(/^CREATE|^REVOKE|^ALTER/));
});

it("rejects a connection appearing after installation and keeps all DDL inside the rejected transaction", async () => {
  const db = database({ clients: [true, true, false] });
  await expect(installStagingLegacyCounterFence(db, staging)).rejects.toThrow("another client or prepared transaction");
  expect(db.$transaction).toHaveBeenCalledTimes(1);
  expect(db.$executeRawUnsafe.mock.calls.flat()).toContainEqual(expect.stringContaining("CREATE FUNCTION"));
  expect(db.calls.at(-1)).toContain("pg_stat_activity");
});

it("sanitizes database failures, including lock timeouts", async () => {
  const db = database();
  db.$executeRawUnsafe.mockRejectedValueOnce(new Error(staging.DATABASE_URL));
  await expect(installStagingLegacyCounterFence(db, staging)).rejects.toThrow(/^[a-zA-Z .]+transaction failed\.$/);
});

it("verifies the post-migration fence in a read-only transaction and never recreates a missing fence", async () => {
  const present = database({ exists: true });
  await expect(verifyStagingLegacyCounterFence(present, staging)).resolves.toEqual({ verifiedTables: 2 });
  expect(present.calls[0]).toBe("SET TRANSACTION READ ONLY");
  expect(present.$executeRawUnsafe.mock.calls).toHaveLength(2);
  const absent = database();
  await expect(verifyStagingLegacyCounterFence(absent, staging)).rejects.toThrow("fence is absent");
  expect(absent.$executeRawUnsafe.mock.calls).toHaveLength(2);
});

async function withRetryClock(run: () => Promise<void>) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    await run();
  } finally {
    vi.useRealTimers();
  }
}

it("retries a transient other-client conflict using a complete fresh read-only transaction", async () => {
  await withRetryClock(async () => {
    const db = database({ exists: true, clients: [false, true] });
    const result = expect(verifyStagingLegacyCounterFence(db, staging)).resolves.toEqual({ verifiedTables: 2 });
    await vi.advanceTimersByTimeAsync(1_499);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.lifecycle).toEqual(["begin", "settled", "disconnect"]);
    await vi.advanceTimersByTimeAsync(1);
    await result;
    expect(db.$transaction).toHaveBeenCalledTimes(2);
    expect(db.$disconnect).toHaveBeenCalledOnce();
    expect(db.transactions[0]).not.toBe(db.transactions[1]);
    expect(db.lifecycle).toEqual(["begin", "settled", "disconnect", "begin", "settled"]);
    for (const sql of ["SET TRANSACTION READ ONLY", "pg_catalog.pg_database", "pg_catalog.pg_inherits", "pronargdefaults", "pg_catalog.pg_trigger", "pg_stat_clear_snapshot", "pg_stat_activity", "pg_prepared_xacts"]) {
      expect(db.calls.filter((call) => call.includes(sql))).toHaveLength(2);
    }
    expect(db.$executeRawUnsafe.mock.calls.flat()).not.toContainEqual(expect.stringMatching(/^CREATE|^REVOKE|^ALTER|^LOCK/));
    for (const [, options] of db.$transaction.mock.calls) {
      expect(options).toMatchObject({ isolationLevel: "RepeatableRead" });
    }
  });
});

it("fails closed after at most three attempts and shares one total Prisma timing budget", async () => {
  await withRetryClock(async () => {
    const db = database({ exists: true, clients: [false, false, false] });
    const result = expect(verifyStagingLegacyCounterFence(db, staging)).rejects.toThrow("another client or prepared transaction");
    await vi.advanceTimersByTimeAsync(4_500);
    await result;
    expect(db.$transaction).toHaveBeenCalledTimes(3);
    expect(db.$disconnect).toHaveBeenCalledTimes(2);
    const elapsed = [0, 1_500, 4_500];
    db.$transaction.mock.calls.forEach(([, options], index) => {
      const { maxWait, timeout } = options as { maxWait: number; timeout: number };
      expect(maxWait).toBeGreaterThan(0);
      expect(timeout).toBeGreaterThan(0);
      expect(maxWait + timeout).toBeLessThanOrEqual(12_000 - elapsed[index]);
    });
  });
});

it.each([
  [true, false], [false, false], [false, undefined], [undefined, true], ["false", true],
])("never retries prepared transactions or unknown clearance results (%j, %j)", async (clientsClear, preparedClear) => {
  const db = database({ exists: true, clients: [clientsClear], prepared: [preparedClear] });
  await expect(verifyStagingLegacyCounterFence(db, staging)).rejects.toThrow("another client or prepared transaction");
  expect(db.$transaction).toHaveBeenCalledOnce();
  expect(db.$disconnect).not.toHaveBeenCalled();
});

it.each([
  [{ identity: false }, "ownership is unverified"],
  [{ tableRows: [{ name: tables[0], valid: true }] }, "table catalog differs"],
  [{ exists: true, badCatalog: true }, "unexpected objects"],
  [{ exists: false }, "fence is absent"],
] as const)("does not retry identity or catalog failures (%j)", async (options, message) => {
  const db = database({ exists: true, ...options });
  await expect(verifyStagingLegacyCounterFence(db, staging)).rejects.toThrow(message);
  expect(db.$transaction).toHaveBeenCalledOnce();
  expect(db.$disconnect).not.toHaveBeenCalled();
});

it("sanitizes query errors instead of retrying them", async () => {
  const db = database({ exists: true });
  db.$queryRawUnsafe.mockRejectedValueOnce(new Error(staging.DATABASE_URL));
  await expect(verifyStagingLegacyCounterFence(db, staging)).rejects.toThrow(/^Release staging counter fence verification failed\.$/);
  expect(db.$transaction).toHaveBeenCalledOnce();
  expect(db.$disconnect).not.toHaveBeenCalled();
});

it("fails closed if disconnect fails before a retry", async () => {
  const db = database({ exists: true, clients: [false, true] });
  db.$disconnect.mockRejectedValueOnce(new Error(staging.DATABASE_URL));
  await expect(verifyStagingLegacyCounterFence(db, staging)).rejects.toThrow(/^Release staging counter fence verification failed\.$/);
  expect(db.$transaction).toHaveBeenCalledOnce();
  expect(db.$disconnect).toHaveBeenCalledOnce();
});

it("rejects a successful transaction returned after the total deadline", async () => {
  await withRetryClock(async () => {
    const db = database({ exists: true });
    db.$transaction.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 12_000));
      return { verifiedTables: 2 };
    });
    const result = expect(verifyStagingLegacyCounterFence(db, staging)).rejects.toThrow("verification deadline exceeded");
    await vi.advanceTimersByTimeAsync(12_000);
    await result;
    expect(db.$transaction).toHaveBeenCalledOnce();
    expect(db.$disconnect).not.toHaveBeenCalled();
  });
});

it("does not start a second transaction if disconnect consumes the deadline", async () => {
  await withRetryClock(async () => {
    const db = database({ exists: true, clients: [false, true] });
    db.$disconnect.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 12_000));
    });
    const result = expect(verifyStagingLegacyCounterFence(db, staging)).rejects.toThrow("verification deadline exceeded");
    await vi.advanceTimersByTimeAsync(12_000);
    await result;
    expect(db.$transaction).toHaveBeenCalledOnce();
    expect(db.$disconnect).toHaveBeenCalledOnce();
  });
});

it("does not retry installation when a client conflict is observed", async () => {
  const db = database({ exists: false, clients: [false, true] });
  await expect(installStagingLegacyCounterFence(db, staging)).rejects.toThrow("another client or prepared transaction");
  expect(db.$transaction).toHaveBeenCalledOnce();
  expect(db.$disconnect).not.toHaveBeenCalled();
  expect(db.$executeRawUnsafe.mock.calls.flat()).not.toContainEqual(expect.stringMatching(/^CREATE|^REVOKE|^ALTER/));
});
