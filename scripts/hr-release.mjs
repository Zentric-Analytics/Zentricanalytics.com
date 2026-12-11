import { spawnSync } from "node:child_process";
import { reconcileHrRolePermissions, runHrBootstrap } from "./hr-bootstrap-lib.mjs";
import { hrEnvironmentChecks, runHrPreflight } from "./hr-preflight-lib.mjs";
import { verifyReleaseMigrationLedger } from "./hr-migration-ledger.mjs";
import { assertApprovedReleaseProvenance, readReleaseProvenance } from "./hr-release-provenance.mjs";
import { acceptsArchivedRestoreForRelease } from "./hr-backup-policy.mjs";
import { verifyRecruitmentReleaseSafety, verifyStagingRecruitmentHistory } from "./hr-recruitment-release.mjs";
import { assertSharedStagingApplicationServices, assertStagingMaintenanceIsLive, readStagingReleasePhase, verifyStagingMaintenanceRelease } from "./hr-staging-maintenance.mjs";
import { verifyStagingMigrationCompatibility } from "./hr-staging-migration-preflight.mjs";

let stagingReleasePhase;
try {
  stagingReleasePhase = readStagingReleasePhase(process.env);
  if (stagingReleasePhase === "maintenance") {
    const release = await verifyStagingMaintenanceRelease(process.env);
    if (process.env.HR_STAGING_EMAIL_INCIDENT_INVENTORY === "true") {
      const { PrismaClient } = await import("@prisma/client");
      const { inspectStagingEmailIncident } = await import("./hr-staging-email-recovery.mjs");
      const db = new PrismaClient();
      try {
        await inspectStagingEmailIncident(db, process.env, console.info);
      } finally {
        await db.$disconnect();
      }
    }
    if (process.env.HR_STAGING_OFFER_PLACEMENT_APPLICATION_ID) {
      const { PrismaClient } = await import("@prisma/client");
      const { inspectStagingOfferPlacement } = await import("./hr-staging-offer-placement.mjs");
      const db = new PrismaClient();
      try {
        await inspectStagingOfferPlacement(db, process.env, console.info);
      } catch {
        console.error("Staging offer placement inspection did not complete.");
      } finally {
        await db.$disconnect();
      }
    }
    const message = `PASS staging maintenance release ${release.commit} with manifest ${release.manifestSha256}.\n`;
    await new Promise(resolve => process.stdout.write(message, resolve));
    process.exit(0);
  }
} catch {
  console.error("BLOCKED staging maintenance release identity or source could not be verified.");
  process.exit(1);
}

const { PrismaClient } = await import("@prisma/client");

const report = (message) => console.info(message);
const releaseOptions = { allowArchivedRestoreForRelease: true };
const configuration = hrEnvironmentChecks(process.env, releaseOptions);
if (configuration.issues.length) {
  configuration.issues.forEach((issue) => console.error(`BLOCKED ${issue}`));
  process.exit(1);
}
const protectedRelease = ["staging", "production"].includes(configuration.appEnv);
const stagingSharedDefault = stagingReleasePhase === "shared-default";
const migrationUrl = process.env.MIGRATION_DATABASE_URL;
let provenance;
try {
  provenance = await readReleaseProvenance();
  if (protectedRelease) {
    assertApprovedReleaseProvenance(process.env, provenance);
    if (process.env.HR_RELEASE_EXECUTION_CONFIRM !== "apply-approved-release") {
      throw new Error("Release requires explicit execution authorization.");
    }
    if (stagingSharedDefault) {
      assertSharedStagingApplicationServices(process.env);
      await assertStagingMaintenanceIsLive(process.env);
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
if (acceptsArchivedRestoreForRelease(process.env)) {
  report("PASS owner-approved production release accepted the archived restore drill dated 2026-08-02.");
}

// Runtime keeps DATABASE_URL. Only the bounded migration subprocess receives
// the separately approved DDL connection, when configured.
const ledgerClient = new PrismaClient(migrationUrl ? { datasources: { db: { url: migrationUrl } } } : undefined);
const runtimeBindingClient = stagingSharedDefault ? null : new PrismaClient();
const stagingFence = stagingSharedDefault ? await import("./hr-staging-legacy-counter-fence.mjs") : null;
try {
  if (stagingSharedDefault) await stagingFence.assertSharedStagingDatabase(ledgerClient, process.env);
  await verifyReleaseMigrationLedger(ledgerClient, provenance.migrations, configuration.appEnv);
  report("PASS release migration ledger is compatible with the candidate.");
  const recruitment = stagingSharedDefault
    ? await verifyStagingRecruitmentHistory(ledgerClient)
    : await verifyRecruitmentReleaseSafety(ledgerClient, process.env, runtimeBindingClient);
  report(`PASS recruitment numeric history and release prerequisites checked. Pending cutover: ${recruitment.pendingCutover}.`);
  if (stagingSharedDefault) {
    await verifyStagingMigrationCompatibility(ledgerClient);
    const initialized = await ledgerClient.hrUserRole.count({
      where: { revokedAt: null, role: { key: "ADMIN" }, user: { status: "ACTIVE" } },
    });
    if (!initialized) throw new Error("Release requires an existing staging HRMS administrator before migration.");
    await assertStagingMaintenanceIsLive(process.env);
    if (recruitment.pendingCutover) {
      await stagingFence.installStagingLegacyCounterFence(ledgerClient, process.env);
    } else {
      await stagingFence.verifyStagingLegacyCounterFence(ledgerClient, process.env);
    }
    await verifyStagingRecruitmentHistory(ledgerClient);
    report("PASS staging maintenance, migration compatibility, and retired counter guards.");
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

const executable = process.platform === "win32" ? "yarn.cmd" : "yarn";
const migration = spawnSync(executable, ["prisma", "migrate", "deploy"], { stdio: "inherit", shell: false, env: { ...process.env, ...(migrationUrl ? { DATABASE_URL: migrationUrl } : {}) } });
if (migration.error || migration.status !== 0) {
  console.error("BLOCKED Prisma migration deployment failed.");
  process.exit(1);
}

const migratedLedgerClient = new PrismaClient(migrationUrl ? { datasources: { db: { url: migrationUrl } } } : undefined);
try {
  await verifyReleaseMigrationLedger(migratedLedgerClient, provenance.migrations, configuration.appEnv, { requireComplete: true });
  if (stagingSharedDefault) {
    await stagingFence.verifyStagingLegacyCounterFence(migratedLedgerClient, process.env);
    const recruitment = await verifyStagingRecruitmentHistory(migratedLedgerClient);
    if (recruitment.pendingCutover) throw new Error("Release staging recruitment cutover remains pending.");
    await verifyStagingMigrationCompatibility(migratedLedgerClient);
    await assertStagingMaintenanceIsLive(process.env);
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
    if (stagingSharedDefault) throw new Error("Release requires an existing staging HRMS administrator.");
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
  if (stagingSharedDefault && process.env.HR_STAGING_RECEIPT_RECOVERY_SINCE) {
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
