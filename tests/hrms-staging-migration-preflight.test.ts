import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { PrismaClient } from "@prisma/client";
import { assertStagingOnlineMigrations, verifyStagingMigrationCompatibility } from "../scripts/hr-staging-migration-preflight.mjs";
import { hrEnvironmentChecks } from "../scripts/hr-preflight-lib.mjs";
import { productionBackupPolicyIssues } from "../scripts/hr-backup-policy.mjs";
import { verifyStagingRecruitmentHistory } from "../scripts/hr-recruitment-release.mjs";

const { assertStagingCodeOnlyRelease } = await import(new URL("../scripts/hr-staging-release.mjs", import.meta.url).href);

const initialShape = {
  hasRetentionPolicies: false,
  createdRetentionPolicies: false,
  updatedRetentionConstraint: false,
  replacedOfferIndex: false,
  hasOfferHistoryIndex: false,
  hasOfferVersionUniqueness: true,
  hasOriginalOfferIndex: true,
  hasOriginalOfferIndexObject: true,
};

function stagingDatabase(shape = initialShape, incompatible = false) {
  const tx = {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn().mockResolvedValueOnce([shape]).mockResolvedValueOnce([{ incompatible }]),
  };
  const $transaction = vi.fn(async (work: (client: typeof tx) => Promise<void>) => work(tx));
  return { tx, client: { $transaction } as unknown as PrismaClient, $transaction };
}

describe("shared staging migration data checks", () => {
  it("admits the expected starting catalog through a read-only transaction", async () => {
    const { client, tx, $transaction } = stagingDatabase();
    await expect(verifyStagingMigrationCompatibility(client)).resolves.toBeUndefined();
    expect(tx.$executeRaw).toHaveBeenCalledWith(["SET TRANSACTION READ ONLY"]);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect($transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "RepeatableRead", timeout: 30_000 });
  });

  it("refuses to replace the aggregate index without a valid version-level uniqueness rule", async () => {
    const { client } = stagingDatabase({ ...initialShape, hasOfferVersionUniqueness: false });
    await expect(verifyStagingMigrationCompatibility(client)).rejects.toThrow("offer acceptance indexes");
  });

  it("refuses an unexpected new history index or a retention table outside the migration ledger", async () => {
    const overlap = stagingDatabase({ ...initialShape, hasOfferHistoryIndex: true });
    await expect(verifyStagingMigrationCompatibility(overlap.client)).rejects.toThrow("offer acceptance indexes");
    const retention = stagingDatabase({ ...initialShape, hasRetentionPolicies: true });
    await expect(verifyStagingMigrationCompatibility(retention.client)).rejects.toThrow("retention catalog and ledger");
  });

  it("checks retention data when resuming between the two retention migrations", async () => {
    const shape = { ...initialShape, hasRetentionPolicies: true, createdRetentionPolicies: true };
    await expect(verifyStagingMigrationCompatibility(stagingDatabase(shape, true).client))
      .rejects.toThrow("retention policies conflict");
    await expect(verifyStagingMigrationCompatibility(stagingDatabase(shape).client)).resolves.toBeUndefined();
  });

  it("admits a completed transition with the old aggregate index gone", async () => {
    const shape = {
      hasRetentionPolicies: true,
      createdRetentionPolicies: true,
      updatedRetentionConstraint: true,
      replacedOfferIndex: true,
      hasOfferHistoryIndex: true,
      hasOfferVersionUniqueness: true,
      hasOriginalOfferIndex: false,
      hasOriginalOfferIndexObject: false,
    };
    await expect(verifyStagingMigrationCompatibility(stagingDatabase(shape).client)).resolves.toBeUndefined();
  });
});

function historyDatabase(globalCounter: boolean, ledgerFinished: boolean, counterAnomalies = 0, missingReference = false) {
  const columns = [
    { table: "Applicant", column: "applicantNumber" },
    { table: "JobApplication", column: "applicationId" },
    { table: "JobApplication", column: "applicationReference" },
    { table: "HrVacancy", column: "vacancyNumber" },
    { table: "HrRecruitmentNumberSequence", column: "lastValue" },
    { table: "HrVacancyNumberSequence", column: "lastValue" },
    { table: "_prisma_migrations", column: "migration_name" },
  ];
  if (missingReference) columns.shift();
  if (globalCounter) columns.push({ table: "HrRecruitmentGlobalNumberSequence", column: "lastValue" });
  const query = vi.fn().mockResolvedValueOnce(columns);
  for (let reference = 0; reference < (missingReference ? 3 : 4); reference++) {
    query.mockResolvedValueOnce([{ anomalies: 0 }]);
  }
  query
    .mockResolvedValueOnce([{ anomalies: counterAnomalies }])
    .mockResolvedValueOnce([{ anomalies: 0 }]);
  if (globalCounter) query.mockResolvedValueOnce([{ anomalies: 0 }]);
  query.mockResolvedValueOnce([{ finished: ledgerFinished }]);
  const tx = { $executeRawUnsafe: vi.fn(), $queryRawUnsafe: query };
  return { $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)) } as unknown as PrismaClient;
}

describe("shared staging recruitment ledger and counters", () => {
  it("checks both legacy counters before cutover and accepts a matching global counter after cutover", async () => {
    await expect(verifyStagingRecruitmentHistory(historyDatabase(false, false))).resolves.toMatchObject({ pendingCutover: true });
    await expect(verifyStagingRecruitmentHistory(historyDatabase(true, true))).resolves.toMatchObject({ pendingCutover: false });
  });

  it("refuses partial allocator state and exhausted counters", async () => {
    await expect(verifyStagingRecruitmentHistory(historyDatabase(true, false))).rejects.toThrow("catalog and ledger disagree");
    await expect(verifyStagingRecruitmentHistory(historyDatabase(false, true))).rejects.toThrow("catalog and ledger disagree");
    await expect(verifyStagingRecruitmentHistory(historyDatabase(false, false, 1))).rejects.toThrow("safe allocation capacity");
    await expect(verifyStagingRecruitmentHistory(historyDatabase(false, false, 0, true))).rejects.toThrow("reference catalog is incomplete");
  });
});

it("admits completed ledgers and only checksum-pinned rolling-compatible pending migrations", () => {
  const pending = [{ name: "20261212000100_add_nullable_column", checksum: "a".repeat(64) }];
  expect(() => assertStagingOnlineMigrations([])).not.toThrow();
  expect(() => assertStagingOnlineMigrations(pending)).toThrow("requires a separate compatibility approval or migration operation");
  expect(() => assertStagingOnlineMigrations(pending, { [pending[0].name]: "b".repeat(64) })).toThrow();
  expect(() => assertStagingOnlineMigrations(pending, { [pending[0].name]: pending[0].checksum })).not.toThrow();
});

it("admits the exact additive organizational and recruitment migration by its reviewed file digest", () => {
  const name = "20261214120000_hr_organizational_foundation_and_stage8_reopen";
  const sql = readFileSync(`prisma/migrations/${name}/migration.sql`);
  const checksum = createHash("sha256").update(sql).digest("hex");
  expect(checksum).toBe("33b97d0f9c58af48238e6b44ac80868b80ac396b44535f876e86e2347161d8e3");
  expect(() => assertStagingOnlineMigrations([{ name, checksum }])).not.toThrow();
  expect(() => assertStagingOnlineMigrations([{ name, checksum: "0".repeat(64) }])).toThrow("requires a separate compatibility approval");
});


it("admits the Stage 3 migrations only with their exact reviewed SQL digests", () => {
  const migrations = [
    {
      name: "20261215100000_stage3_activity_publication",
      checksum: "f16633bda91fe4bf18f8beed0077fc1d17cb5fbb97bca544149f815aba941a2a",
    },
    {
      name: "20261215100000_stage3_instruction_draft",
      checksum: "d32f4bb410601006bf2ddc9ba683aa1548cfa411fe4006a96edf15ec0503640c",
    },
  ];

  for (const { name, checksum } of migrations) {
    const sql = readFileSync(`prisma/migrations/${name}/migration.sql`);
    expect(createHash("sha256").update(sql).digest("hex")).toBe(checksum);
    expect(() => assertStagingOnlineMigrations([{ name, checksum }])).not.toThrow();
    expect(() => assertStagingOnlineMigrations([{ name, checksum: "0".repeat(64) }]))
      .toThrow("requires a separate compatibility approval or migration operation");
  }

  expect(() => assertStagingOnlineMigrations([{
    name: "20261215100000_unreviewed_migration",
    checksum: "f".repeat(64),
  }])).toThrow("requires a separate compatibility approval or migration operation");
});

it("admits employee lifecycle delivery migrations only with their exact reviewed SQL digests", () => {
  const migrations = [
    {
      name: "20261216170000_employee_lifecycle_delivery_states",
      checksum: "31dc0b9b2cbf09c32267abd9725e393e4fe10c64d38a9faf8ea57173bbdbdb3e",
    },
    {
      name: "20261216170100_employee_lifecycle_delivery_evidence",
      checksum: "c4c23ad2d07b2ee38710b42c4483e4708cf61a9457127be0ada38822a2ef5b8d",
    },
    {
      name: "20261216170200_employee_personal_email_verification",
      checksum: "21905fec7a7fe2530b942ed892b0c235ecb8f48135cfcc0daac127c33d69a875",
    },
  ];

  for (const { name, checksum } of migrations) {
    const sql = readFileSync(`prisma/migrations/${name}/migration.sql`);
    expect(createHash("sha256").update(sql).digest("hex")).toBe(checksum);
    expect(() => assertStagingOnlineMigrations([{ name, checksum }])).not.toThrow();
    expect(() => assertStagingOnlineMigrations([{ name, checksum: "0".repeat(64) }]))
      .toThrow("requires a separate compatibility approval or migration operation");
  }
});

it("admits the additive mailbox credential handoff migration only with its exact reviewed SQL digest", () => {
  const name = "20261217120000_employee_mailbox_credential_handoff";
  const sql = readFileSync(`prisma/migrations/${name}/migration.sql`);
  const checksum = createHash("sha256").update(sql).digest("hex");
  expect(checksum).toBe("f88a72554d8adb7610e9b31b0bd1e533827ec882ddc4462e474cd1e9ba2a9830");
  expect(sql.toString("utf8")).toMatch(/CREATE TABLE "HrMailboxCredentialHandoff"/);
  expect(sql.toString("utf8")).not.toMatch(/\b(DROP TABLE|DELETE FROM|UPDATE "(?:HrEmployee|JobApplication|HrEmailOutbox)")\b/i);
  expect(() => assertStagingOnlineMigrations([{ name, checksum }])).not.toThrow();
  expect(() => assertStagingOnlineMigrations([{ name, checksum: "0".repeat(64) }])).toThrow("requires a separate compatibility approval or migration operation");
});

describe("code-only Staging recovery policy", () => {
  const staging = {
    APP_ENV: "staging", RENDER: "true", IS_PULL_REQUEST: "false",
    RENDER_SERVICE_ID: "srv-d8s6ovvavr4c73fctksg", RENDER_SERVICE_TYPE: "web",
    RENDER_GIT_REPO_SLUG: "Zentric-Analytics/Zentricanalytics.com", RENDER_GIT_BRANCH: "dev",
    APPLICATION_BASE_URL: "https://staging.zentricanalytics.com",
    HR_RELEASE_EXECUTION_CONFIRM: "apply-approved-release", HR_WORKERS_ENABLED: "false", EMAIL_PROVIDER: "console",
  };

  it("accepts the exact contained Staging target with a complete ledger and no recovery declarations", () => {
    expect(() => assertStagingCodeOnlyRelease(staging, [])).not.toThrow();
  });

  it.each([
    { APP_ENV: "production" }, { APP_ENV: "test" }, { APP_ENV: undefined },
    { RENDER_SERVICE_ID: "unknown" }, { RENDER: undefined }, { RENDER_SERVICE_TYPE: "cron" },
    { RENDER_GIT_REPO_SLUG: "Zentric-Analytics/another-repository" }, { RENDER_GIT_BRANCH: "main" },
    { APPLICATION_BASE_URL: "https://other-staging.example.test" }, { IS_PULL_REQUEST: "true" },
    { HR_RELEASE_EXECUTION_CONFIRM: undefined }, { MIGRATION_DATABASE_URL: "other" },
    { HR_WORKERS_ENABLED: "true" }, { HR_STAGING_INTAKE_FIXTURE: "{}" }, { EMAIL_PROVIDER: "resend" },
  ])("does not extend the policy to an altered release identity or containment %j", (override) => {
    expect(() => assertStagingCodeOnlyRelease({ ...staging, ...override }, [])).toThrow();
  });

  it("stops for a pending migration even when its exact checksum is approved for online compatibility", () => {
    const name = "20261217120000_employee_mailbox_credential_handoff";
    const checksum = createHash("sha256").update(readFileSync(`prisma/migrations/${name}/migration.sql`)).digest("hex");
    const pending = [{ name, checksum }];
    expect(() => assertStagingOnlineMigrations(pending)).not.toThrow();
    expect(() => assertStagingCodeOnlyRelease(staging, pending)).toThrow("requires a complete migration ledger");
    expect(() => assertStagingCodeOnlyRelease(staging, undefined)).toThrow("requires a complete migration ledger");
    expect(() => assertStagingCodeOnlyRelease({ ...staging, HR_STAGING_MIGRATION_PHASE: "additive" }, []))
      .toThrow("requires a complete migration ledger");
  });

  it("preserves the production backup and restore failures even with Staging service metadata", () => {
    const production = { ...staging, APP_ENV: "production", APPLICATION_BASE_URL: "https://zentricanalytics.com" };
    const options = { allowArchivedRestoreForRelease: true };
    const issues = productionBackupPolicyIssues(production, undefined, options);
    expect(issues).toContain("Production point-in-time recovery must be enabled.");
    expect(issues).toContain("A successful isolated restore drill within the last quarter is required.");
    expect(hrEnvironmentChecks(production).issues).toEqual(expect.arrayContaining(issues));
  });
});
