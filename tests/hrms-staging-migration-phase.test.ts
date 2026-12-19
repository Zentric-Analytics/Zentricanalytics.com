import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { verifyStagingAuthenticationActivationCompatibility } from "../scripts/hr-staging-migration-preflight.mjs";
import {
  assertStagingMigrationFence,
  assertStagingMigrationPhase,
  isAppliedStagingMigrationPlan,
  STAGING_AUTH_ACTIVATION_MIGRATION,
  STAGING_ADDITIVE_MIGRATIONS,
  STAGING_PURGE_MIGRATION,
  STAGING_RESET_SQL_SHA256,
} from "../scripts/hr-staging-migration-phase.mjs";

const additiveAndPurge = [
  ...STAGING_ADDITIVE_MIGRATIONS.map(([name, checksum]) => ({ name, checksum })),
  { name: STAGING_PURGE_MIGRATION[0], checksum: STAGING_PURGE_MIGRATION[1] },
];
const purgeOnly = additiveAndPurge.slice(-1);

describe("staging phased migration safety gate", () => {
  it("requires the exact validated predecessor constraint and compatible history rows", async () => {
    const prior = `CHECK ((("source" = 'USER'::text) AND ("changedById" IS NOT NULL)) OR (("source" = 'SCHEDULED_JOB'::text) AND ("changedById" IS NULL)))`;
    const withShape = (shape: Record<string, unknown>) => {
      const tx = { $executeRaw: async () => 0, $queryRaw: async () => [shape] };
      return { $transaction: (callback: (client: typeof tx) => unknown) => callback(tx) };
    };
    const valid = { hasHistoryTable: true, hasValidatedPriorConstraint: true, priorConstraintDefinition: prior, hasIncompatibleRows: false };
    await expect(verifyStagingAuthenticationActivationCompatibility(withShape(valid) as never)).resolves.toBeUndefined();
    await expect(verifyStagingAuthenticationActivationCompatibility(withShape({ ...valid, priorConstraintDefinition: "CHECK (true)" }) as never)).rejects.toThrow("incompatible");
    await expect(verifyStagingAuthenticationActivationCompatibility(withShape({ ...valid, hasIncompatibleRows: true }) as never)).rejects.toThrow("incompatible");
  });

  it("admits only the exact 96→97 authentication activation transition", () => {
    const approved = [{ name: STAGING_AUTH_ACTIVATION_MIGRATION[0], checksum: STAGING_AUTH_ACTIVATION_MIGRATION[1] }];
    expect(assertStagingMigrationPhase("auth-activation-maintenance", 96, approved)).toBe("maintenance-only");
    expect(assertStagingMigrationPhase("auth-activation-apply", 96, approved)).toBe("apply-auth-activation");
    expect(assertStagingMigrationPhase("auth-activation-apply", 97, [])).toBe("release-complete");
    expect(() => assertStagingMigrationPhase("auth-activation-maintenance", 95, approved)).toThrow();
    expect(() => assertStagingMigrationPhase("auth-activation-maintenance", 96, [])).toThrow();
    expect(() => assertStagingMigrationPhase("auth-activation-apply", 96, [{ ...approved[0], checksum: "0".repeat(64) }])).toThrow();
    expect(() => assertStagingMigrationPhase("auth-activation-apply", 96, [{ name: "unexpected", checksum: "a".repeat(64) }])).toThrow();
    expect(isAppliedStagingMigrationPlan("apply-auth-activation")).toBe(true);
    expect(isAppliedStagingMigrationPlan("apply-additive")).toBe(true);
    expect(isAppliedStagingMigrationPlan("apply-purge")).toBe(true);
    expect(isAppliedStagingMigrationPlan("maintenance-only")).toBe(false);
  });

  it("pins the atomic migration SQL to its reviewed SHA-256", () => {
    const migrationPath = resolve("prisma/migrations", STAGING_AUTH_ACTIVATION_MIGRATION[0], "migration.sql");
    const digest = createHash("sha256").update(readFileSync(migrationPath)).digest("hex");
    expect(digest).toBe(STAGING_AUTH_ACTIVATION_MIGRATION[1]);
    const sql = readFileSync(migrationPath, "utf8").trim();
    expect(sql.startsWith("BEGIN;")).toBe(true);
    expect(sql.endsWith("COMMIT;")).toBe(true);
  });

  it("admits only the exact 83→88 additive and 88→89 purge transitions", () => {
    expect(assertStagingMigrationPhase("maintenance", 83, additiveAndPurge)).toBe("maintenance-only");
    expect(assertStagingMigrationPhase("additive", 83, additiveAndPurge)).toBe("apply-additive");
    expect(assertStagingMigrationPhase("additive", 88, purgeOnly)).toBe("additive-complete");
    expect(assertStagingMigrationPhase("purge", 88, purgeOnly)).toBe("apply-purge");
    expect(assertStagingMigrationPhase("purge", 89, [])).toBe("release-complete");
  });

  it("rejects wrong order, wrong counts, altered checksums and unknown migrations", () => {
    expect(() => assertStagingMigrationPhase("maintenance", 88, purgeOnly)).toThrow();
    expect(() => assertStagingMigrationPhase("maintenance", 83, additiveAndPurge.slice().reverse())).toThrow();
    expect(() => assertStagingMigrationPhase("purge", 83, additiveAndPurge)).toThrow();
    expect(() => assertStagingMigrationPhase("additive", 82, additiveAndPurge)).toThrow();
    expect(() => assertStagingMigrationPhase("additive", 83, additiveAndPurge.slice().reverse())).toThrow();
    expect(() => assertStagingMigrationPhase("additive", 83, additiveAndPurge.map((row, i) => i ? row : { ...row, checksum: "0".repeat(64) }))).toThrow();
    expect(() => assertStagingMigrationPhase("purge", 88, [{ name: "unexpected", checksum: "a".repeat(64) }])).toThrow();
  });

  it("requires the exact staging target and all release fences before either phase", () => {
    const env = {
      APP_ENV: "staging", RENDER: "true", IS_PULL_REQUEST: "false",
      RENDER_SERVICE_ID: "srv-d8s6ovvavr4c73fctksg", RENDER_SERVICE_TYPE: "web",
      RENDER_GIT_REPO_SLUG: "Zentric-Analytics/Zentricanalytics.com", RENDER_GIT_BRANCH: "dev",
      APPLICATION_BASE_URL: "https://staging.zentricanalytics.com", HR_RELEASE_EXECUTION_CONFIRM: "apply-approved-release",
      HR_STAGING_MIGRATION_PHASE: "additive", HR_WORKERS_ENABLED: "false",
      HR_STAGING_WRITERS_FENCED: "true", HR_STAGING_OUTBOX_CRON_ID: "crn-d9lrvgou01pc738ooh3g",
      HR_STAGING_OUTBOX_CRON_SUSPENDED: "true", HR_STAGING_MAINTENANCE_MODE: "true",
      HR_STAGING_MAINTENANCE_DEPLOYMENT_VERIFIED: "true",
      HR_STAGING_FINAL_BACKUP_SHA256: "a".repeat(64),
      HR_STAGING_RESET_SQL_SHA256: STAGING_RESET_SQL_SHA256,
    };
    expect(() => assertStagingMigrationFence("additive", env)).not.toThrow();
    expect(() => assertStagingMigrationFence("maintenance", { ...env, HR_STAGING_MIGRATION_PHASE: "maintenance", HR_STAGING_MAINTENANCE_DEPLOYMENT_VERIFIED: undefined })).not.toThrow();
    expect(() => assertStagingMigrationFence("additive", { ...env, HR_STAGING_MAINTENANCE_DEPLOYMENT_VERIFIED: "false" })).toThrow("independently verified maintenance-enabled deployment");
    expect(() => assertStagingMigrationFence("purge", { ...env, HR_STAGING_MIGRATION_PHASE: "purge" })).toThrow("reset receipt");
    expect(() => assertStagingMigrationFence("purge", {
      ...env,
      HR_STAGING_MIGRATION_PHASE: "purge",
      HR_STAGING_RESET_RECEIPT_SHA256: "b".repeat(64),
      HR_STAGING_RESET_SQL_SHA256: "c".repeat(64),
    })).toThrow("reviewed staging reset SQL");
    expect(() => assertStagingMigrationFence("additive", { ...env, RENDER_SERVICE_ID: "other" })).toThrow("approved staging Render service");
    expect(() => assertStagingMigrationFence("additive", { ...env, HR_STAGING_OUTBOX_CRON_SUSPENDED: "false" })).toThrow("service fence");
    expect(() => assertStagingMigrationFence("additive", { ...env, HR_STAGING_MAINTENANCE_MODE: "false" })).toThrow("service fence");
    const authBase = { ...env, HR_STAGING_MIGRATION_PHASE: "auth-activation-maintenance" };
    expect(() => assertStagingMigrationFence("auth-activation-maintenance", authBase)).not.toThrow();
    expect(() => assertStagingMigrationFence("auth-activation-apply", {
      ...authBase,
      HR_STAGING_MIGRATION_PHASE: "auth-activation-apply",
      HR_STAGING_MAINTENANCE_DEPLOYMENT_VERIFIED: "true",
    })).not.toThrow();
    expect(() => assertStagingMigrationFence("auth-activation-apply", {
      ...authBase,
      HR_STAGING_MIGRATION_PHASE: "auth-activation-apply",
      HR_STAGING_MAINTENANCE_DEPLOYMENT_VERIFIED: "false",
    })).toThrow("independently verified maintenance-enabled deployment");
  });
});

