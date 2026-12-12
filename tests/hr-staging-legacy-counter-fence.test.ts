import { expect, it, vi } from "vitest";

const { assertSharedStagingDatabase, verifyStagingLegacyCounterFence } =
  await import(new URL("../scripts/hr-staging-legacy-counter-fence.mjs", import.meta.url).href);

const tables = ["HrRecruitmentNumberSequence", "HrVacancyNumberSequence"];
const staging = {
  HR_RELEASE_EXECUTION_CONFIRM: "apply-approved-release",
  APP_ENV: "staging", RENDER: "true", IS_PULL_REQUEST: "false",
  RENDER_SERVICE_ID: "srv-d8s6ovvavr4c73fctksg", RENDER_SERVICE_TYPE: "web",
  RENDER_GIT_BRANCH: "dev", RENDER_GIT_REPO_SLUG: "Zentric-Analytics/Zentricanalytics.com",
  APPLICATION_BASE_URL: "https://staging.zentricanalytics.com",
  DATABASE_URL: "postgresql://stage_default:synthetic@dpg-d8s9itj6sc1c73c6vsl0-a/zentric_analytics_staging?schema=public",
};

function database({ identity = true, present = true, exact = true, triggerCount = 2, tableCount = 2 } = {}) {
  const $executeRawUnsafe = vi.fn(async (_sql: string) => 0);
  const $queryRawUnsafe = vi.fn(async (sql: string, ..._parameters: unknown[]) => {
    if (sql.includes("pg_catalog.pg_database")) return [{ valid: identity }];
    if (sql.includes("pg_catalog.pg_inherits")) return tables.slice(0, tableCount).map(name => ({ name, valid: true }));
    if (sql.includes("pg_catalog.pg_proc p") && sql.includes("pronargdefaults")) return present ? [{ exact }] : [];
    if (sql.includes("pg_catalog.pg_trigger t")) return present ? tables.slice(0, triggerCount).map(name => ({ name, exact: true })) : [];
    throw new Error("Unexpected SQL");
  });
  const tx = { $executeRawUnsafe, $queryRawUnsafe };
  const $transaction = vi.fn(async (action: (client: typeof tx) => Promise<unknown>, _options: unknown) => action(tx));
  return { $transaction, ...tx };
}

it.each([
  { APP_ENV: "production" }, { IS_PULL_REQUEST: "true" }, { HR_RELEASE_EXECUTION_CONFIRM: "" },
  { DATABASE_URL: staging.DATABASE_URL.replace("-a/", "-a.oregon-postgres.render.com/") },
  { DATABASE_URL: staging.DATABASE_URL.replace("-a/", "-a:6432/") },
  { DATABASE_URL: `${staging.DATABASE_URL}&pgbouncer=true` },
  { DATABASE_URL: staging.DATABASE_URL.replace("schema=public", "schema=unrelated") },
])("rejects the wrong target before calling Prisma (%j)", async override => {
  const db = database();
  await expect(verifyStagingLegacyCounterFence(db, { ...staging, ...override })).rejects.toThrow(/Release .*staging/);
  expect(db.$transaction).not.toHaveBeenCalled();
});

it("checks the owner binding and both existing guards read-only without requiring idle clients", async () => {
  const db = database();
  await expect(assertSharedStagingDatabase(db, staging)).resolves.toBeUndefined();
  await expect(verifyStagingLegacyCounterFence(db, staging)).resolves.toEqual({ verifiedTables: 2 });
  expect(db.$executeRawUnsafe.mock.calls.flat()).toEqual([
    "SET TRANSACTION READ ONLY", "SET LOCAL statement_timeout = '5000ms'",
    "SET TRANSACTION READ ONLY", "SET LOCAL statement_timeout = '5000ms'",
  ]);
  const sql = db.$queryRawUnsafe.mock.calls.map(([query]) => query).join("\n");
  expect(sql).toContain("t.tgenabled = 'A'");
  expect(sql).not.toMatch(/pg_stat_activity|pg_prepared_xacts|LOCK TABLE|CREATE TRIGGER/);
});

it.each([
  [{ identity: false }, "ownership is unverified"],
  [{ tableCount: 1 }, "table catalog differs"],
  [{ exact: false }, "unexpected objects"],
  [{ triggerCount: 1 }, "unexpected objects"],
  [{ present: false }, "fence is absent"],
] as const)("stops on catalog or identity failure %j", async (options, message) => {
  const db = database(options);
  await expect(verifyStagingLegacyCounterFence(db, staging)).rejects.toThrow(message);
  expect(db.$executeRawUnsafe.mock.calls).toHaveLength(2);
});

it("sanitizes unexpected database errors", async () => {
  const db = database();
  db.$queryRawUnsafe.mockRejectedValueOnce(new Error(staging.DATABASE_URL));
  await expect(verifyStagingLegacyCounterFence(db, staging)).rejects.toThrow(/^Release staging counter fence verification failed\.$/);
});
