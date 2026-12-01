import { spawnSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";
import { reconcileHrRolePermissions, runHrBootstrap } from "./hr-bootstrap-lib.mjs";
import { hrEnvironmentChecks, runHrPreflight } from "./hr-preflight-lib.mjs";
import { readReleaseMigrations, verifyReleaseMigrationLedger } from "./hr-migration-ledger.mjs";
import { acceptsArchivedRestoreForRelease } from "./hr-backup-policy.mjs";
import { verifyRecruitmentReleaseSafety } from "./hr-recruitment-release.mjs";

const report = (message) => console.info(message);
const releaseOptions = { allowArchivedRestoreForRelease: true };
const configuration = hrEnvironmentChecks(process.env, releaseOptions);
if (configuration.issues.length) {
  configuration.issues.forEach((issue) => console.error(`BLOCKED ${issue}`));
  process.exit(1);
}
report(`HRMS release target environment: ${configuration.appEnv}. Secrets and database location are hidden.`);
if (acceptsArchivedRestoreForRelease(process.env)) {
  report("PASS owner-approved production release accepted the archived restore drill dated 2026-08-02.");
}

// Runtime keeps DATABASE_URL. Only the bounded migration subprocess receives
// the separately approved DDL connection, when configured.
const migrationUrl = process.env.MIGRATION_DATABASE_URL;
const ledgerClient = new PrismaClient(migrationUrl ? { datasources: { db: { url: migrationUrl } } } : undefined);
const runtimeBindingClient = new PrismaClient();
try {
  await verifyReleaseMigrationLedger(ledgerClient, await readReleaseMigrations(), configuration.appEnv);
  report("PASS release migration ledger is compatible with the candidate.");
  const recruitment = await verifyRecruitmentReleaseSafety(ledgerClient, process.env, runtimeBindingClient);
  report(`PASS recruitment numeric history and release prerequisites checked. Pending cutover: ${recruitment.pendingCutover}.`);
} catch (error) {
  const message = error instanceof Error && /^Release [\w .]+$/.test(error.message)
    ? error.message : "Read-only release migration ledger verification failed.";
  console.error(`BLOCKED ${message}`);
  process.exitCode = 1;
} finally {
  await ledgerClient.$disconnect();
  await runtimeBindingClient.$disconnect();
}
if (process.exitCode) process.exit(process.exitCode);

const executable = process.platform === "win32" ? "yarn.cmd" : "yarn";
const migration = spawnSync(executable, ["prisma", "migrate", "deploy"], { stdio: "inherit", shell: false, env: { ...process.env, ...(migrationUrl ? { DATABASE_URL: migrationUrl } : {}) } });
if (migration.error || migration.status !== 0) {
  console.error("BLOCKED Prisma migration deployment failed.");
  process.exit(1);
}

const prisma = new PrismaClient();
try {
  const initialized = await prisma.hrUserRole.findFirst({
    where: { revokedAt: null, role: { key: "ADMIN" }, user: { status: "ACTIVE" } },
    select: { id: true },
  });
  let created = false;
  if (!initialized) {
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
  if (created) report("INITIALIZATION ONLY Deploy once, enroll privileged MFA immediately, remove bootstrap secrets and HR_BOOTSTRAP_ENABLED, then redeploy.");
} catch (error) {
  console.error(`BLOCKED ${error instanceof Error ? error.message : "HRMS release failed."}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
