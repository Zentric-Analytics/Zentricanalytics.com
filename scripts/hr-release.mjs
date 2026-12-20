import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { reconcileHrRolePermissions, runHrBootstrap } from "./hr-bootstrap-lib.mjs";
import { hrEnvironmentChecks, runHrPreflight } from "./hr-preflight-lib.mjs";
import { verifyReleaseMigrationLedger } from "./hr-migration-ledger.mjs";
import { assertApprovedReleaseProvenance, readReleaseProvenance } from "./hr-release-provenance.mjs";
import { acceptsArchivedRestoreForRelease } from "./hr-backup-policy.mjs";
import { verifyStagingFinalBackupReceipt } from "./hr-staging-final-backup-receipt.mjs";
import { verifyRecruitmentReleaseSafety, verifyStagingRecruitmentHistory } from "./hr-recruitment-release.mjs";
import { assertStagingCodeOnlyRelease, assertStagingReleaseConfiguration } from "./hr-staging-release.mjs";
import { assertSharedStagingDatabase, verifyStagingLegacyCounterFence } from "./hr-staging-legacy-counter-fence.mjs";
import { assertStagingOnlineMigrations, verifyStagingAuthenticationActivationCompatibility, verifyStagingMigrationCompatibility } from "./hr-staging-migration-preflight.mjs";
import { assertStagingMigrationFence, isAppliedStagingMigrationPlan, runStagingMigrationPhase } from "./hr-staging-migration-phase.mjs";

const { PrismaClient } = await import("@prisma/client");

const report = (message) => console.info(message);
const releaseOptions = { allowArchivedRestoreForRelease: true };
const configuration = hrEnvironmentChecks(process.env, releaseOptions);
if (configuration.issues.length) {
  configuration.issues.forEach((issue) => console.error(`BLOCKED ${issue}`));
  process.exit(1);
}
const protectedRelease = ["staging", "production"].includes(configuration.appEnv);
const stagingRelease = configuration.appEnv === "staging";
const migrationUrl = process.env.MIGRATION_DATABASE_URL;
const migrationPhase = String(process.env.HR_STAGING_MIGRATION_PHASE ?? "").trim();
let provenance;
try {
  provenance = await readReleaseProvenance();
  if (protectedRelease) {
    assertApprovedReleaseProvenance(process.env, provenance);
    if (process.env.HR_RELEASE_EXECUTION_CONFIRM !== "apply-approved-release") {
      throw new Error("Release requires explicit execution authorization.");
    }
    if (migrationPhase && !stagingRelease) {
      throw new Error("Staging migration phases cannot run outside the approved staging service.");
    }
    if (stagingRelease) {
      assertStagingReleaseConfiguration(process.env);
      if (migrationPhase) assertStagingMigrationFence(migrationPhase, process.env);
    } else if (!migrationUrl) {
      throw new Error("Release requires explicit execution authorization and an independent migration connection.");
    }
  }
} catch (error) {
  const message = error instanceof Error && /^Release [\w .]+$/.test(error.message)
    ? error.message : "Release source provenance could not be verified.";
  console.error(`BLOCKED ${message}`);
  process.exit(1);
}
report(`HRMS release target environment: ${configuration.appEnv}. Secrets and database location are hidden.`);
report(`PASS release source manifest ${provenance.manifestSha256}. Expected migrations: ${provenance.migrationCount}.`);
if (stagingRelease && migrationPhase) {
  try {
    const receipt = await verifyStagingFinalBackupReceipt(process.env);
    report(`PASS verified protected pre-migration archive ${receipt.backupId}; SHA-256 ${receipt.sha256}; release revision ${receipt.releaseSourceSha}.`);
  } catch (error) {
    console.error(`BLOCKED Staging migration admission requires a genuine protected backup receipt: ${error instanceof Error ? error.message : "verification failed"}`);
    process.exit(1);
  }
}
if (acceptsArchivedRestoreForRelease(process.env)) {
  report("PASS owner-approved production release accepted the archived restore drill dated 2026-08-02.");
}

// Runtime keeps DATABASE_URL. Only the bounded migration subprocess receives
// the separately approved DDL connection, when configured.
const ledgerClient = new PrismaClient(migrationUrl ? { datasources: { db: { url: migrationUrl } } } : undefined);
const runtimeBindingClient = stagingRelease ? null : new PrismaClient();
let pendingMigrations;
let completedMigrations;
try {
  if (stagingRelease) await assertSharedStagingDatabase(ledgerClient);
  completedMigrations = await verifyReleaseMigrationLedger(ledgerClient, provenance.migrations, configuration.appEnv);
  pendingMigrations = provenance.migrations.slice(completedMigrations);
  report("PASS release migration ledger is compatible with the candidate.");
  const recruitment = stagingRelease
    ? await verifyStagingRecruitmentHistory(ledgerClient)
    : await verifyRecruitmentReleaseSafety(ledgerClient, process.env, runtimeBindingClient);
  report(`PASS recruitment numeric history and release prerequisites checked. Pending cutover: ${recruitment.pendingCutover}.`);
  if (stagingRelease) {
    await verifyStagingMigrationCompatibility(ledgerClient);
    if (migrationPhase.startsWith("auth-activation-") && completedMigrations === 96) {
      await verifyStagingAuthenticationActivationCompatibility(ledgerClient);
      report("PASS staging authentication activation migration catalog and data compatibility.");
    }
    const initialized = await ledgerClient.hrUserRole.count({
      where: { revokedAt: null, role: { key: "ADMIN" }, user: { status: "ACTIVE" } },
    });
    if (!initialized) throw new Error("Release requires an existing staging HRMS administrator before migration.");
    if (recruitment.pendingCutover) {
      throw new Error("Release staging recruitment cutover requires a separately authorized migration operation.");
    }
    await verifyStagingLegacyCounterFence(ledgerClient);
    if (!migrationPhase) {
      assertStagingOnlineMigrations(pendingMigrations);
      assertStagingCodeOnlyRelease(process.env, pendingMigrations);
    }
    report(migrationPhase
      ? "PASS staging compatibility, retired counter guards, and isolated migration phase admission."
      : "PASS staging migration compatibility, retired counter guards, and complete code-only release ledger.");
  }
} catch (error) {
  const message = error instanceof Error && /^Release [\w .]+$/.test(error.message)
    ? error.message : "Read-only release migration ledger verification failed.";
  console.error(`BLOCKED ${message}`);
  process.exitCode = 1;
} finally {
  await ledgerClient.$disconnect();
  await runtimeBindingClient?.$disconnect();
}
if (process.exitCode) process.exit(process.exitCode);

if (stagingRelease && migrationPhase) {
  try {
    const result = await runStagingMigrationPhase(migrationPhase, {
      root: fileURLToPath(new URL("../", import.meta.url)),
      completedCount: completedMigrations,
      pending: pendingMigrations,
    });
    if (isAppliedStagingMigrationPlan(result)) {
      const phasedClient = new PrismaClient();
      try {
        const completed = await verifyReleaseMigrationLedger(phasedClient, provenance.migrations, configuration.appEnv);
        const remaining = provenance.migrations.slice(completed);
        if (remaining.length !== (migrationPhase === "additive" ? 1 : 0)) {
          throw new Error("Staging migration phase ended at an unexpected ledger state.");
        }
        assertStagingMigrationFence(migrationPhase, process.env);
        report(`PASS staging ${migrationPhase} migration phase completed with ${remaining.length} approved migrations remaining.`);
      } finally {
        await phasedClient.$disconnect();
      }
    } else {
      report(`PASS staging ${migrationPhase} migration phase is already ${result}.`);
    }
  } catch (error) {
    console.error(`BLOCKED ${error instanceof Error ? error.message : "Staging migration phase failed."}`);
    process.exitCode = 1;
  }
  process.exit(process.exitCode ?? 0);
}

if (!stagingRelease) {
  const executable = process.platform === "win32" ? "yarn.cmd" : "yarn";
  const migration = spawnSync(executable, ["prisma", "migrate", "deploy"], {
    stdio: "inherit", shell: false, env: { ...process.env, ...(migrationUrl ? { DATABASE_URL: migrationUrl } : {}) },
  });
  if (migration.error || migration.status !== 0) {
    console.error("BLOCKED Prisma migration deployment failed.");
    process.exit(1);
  }
} else {
  report("PASS staging migration ledger is complete. No pending migrations; Prisma migration deployment was skipped.");
}

const migratedLedgerClient = new PrismaClient(migrationUrl ? { datasources: { db: { url: migrationUrl } } } : undefined);
try {
  await verifyReleaseMigrationLedger(migratedLedgerClient, provenance.migrations, configuration.appEnv, { requireComplete: true });
  if (stagingRelease) {
    await verifyStagingLegacyCounterFence(migratedLedgerClient);
    const recruitment = await verifyStagingRecruitmentHistory(migratedLedgerClient);
    if (recruitment.pendingCutover) throw new Error("Release staging recruitment cutover remains pending.");
    await verifyStagingMigrationCompatibility(migratedLedgerClient);
  }
  report("PASS all approved migration entries are complete.");
} catch {
  console.error("BLOCKED release migration ledger is incomplete or differs from the approved manifest.");
  process.exitCode = 1;
} finally {
  await migratedLedgerClient.$disconnect();
}
if (process.exitCode) process.exit(process.exitCode);

const prisma = new PrismaClient();
try {
  const initialized = await prisma.hrUserRole.findFirst({
    where: { revokedAt: null, role: { key: "ADMIN" }, user: { status: "ACTIVE" } },
    select: { id: true },
  });
  let created = false;
  if (!initialized) {
    if (stagingRelease) throw new Error("Release requires an existing staging HRMS administrator.");
    if (String(process.env.HR_BOOTSTRAP_ENABLED).toLowerCase() !== "true") {
      throw new Error("HRMS is not initialized. Set the one-time HR_BOOTSTRAP_ENABLED flag and guarded bootstrap secrets.");
    }
    const result = await runHrBootstrap(prisma, process.env, report);
    created = result.status === "created";
  } else {
    report("PASS HRMS already initialized; bootstrap was skipped and bootstrap secrets were not read.");
  }
  await reconcileHrRolePermissions(prisma, report);
  const preflight = await runHrPreflight(prisma, process.env, report, { ...releaseOptions, allowInitialMfaEnrollment: created });
  if (!preflight.ready) throw new Error("HRMS release preflight failed.");
  if (stagingRelease) {
    const { reportStagingRecruitmentConfiguration } = await import("./hr-staging-recruitment-readiness.mjs");
    await reportStagingRecruitmentConfiguration(prisma, report);
  }
  if (stagingRelease && process.env.HR_STAGING_RECEIPT_RECOVERY_SINCE) {
    const { recoverStagingApplicationReceipts } = await import("./hr-staging-email-recovery.mjs");
    await recoverStagingApplicationReceipts(prisma, process.env, report);
  }
  if (created) report("INITIALIZATION ONLY Deploy once, enroll privileged MFA immediately, remove bootstrap secrets and HR_BOOTSTRAP_ENABLED, then redeploy.");
} catch (error) {
  console.error(`BLOCKED ${error instanceof Error ? error.message : "HRMS release failed."}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}

