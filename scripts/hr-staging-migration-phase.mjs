import { cp, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { assertStagingReleaseTarget } from "./hr-staging-release.mjs";

export const STAGING_ADDITIVE_MIGRATIONS = Object.freeze([
  ["20261212180000_recruitment_without_org_placement", "a7a0a0b321f788a0281a87aecadba9479cc4b825d853145ee283e29b8f57e2f4"],
  ["20261213040000_bind_account_invitation_recipient", "3a0610b1a0241a38596167acd21a39aac660f1fd0b78fb1b7ec2c27ae259666a"],
  ["20261213041000_case_specific_eligibility", "7cb4e9a03faa911f4977d1b9a9e92adf9300294a286c339895f0020d8628c80e"],
  ["20261213042000_primary_final_hiring_decision", "c3df9fc66a49f46d5e1331a5adb0322e2c7eed843380f49cf1c3c143ba68970d"],
  ["20261213043000_preserve_vacancy_department_label", "c50e259d6853b5789d9a56de85afe43edb8e190da03876271e33d8d5014a77fe"],
]);

export const STAGING_PURGE_MIGRATION = Object.freeze([
  "20261213150000_remove_retired_enterprise_architecture",
  "29000e4f2251b30f554dfbe0e4c64b48b01a2f036149b27eb287d8dbff567082",
]);

// Separate, exact gate for the 96→97 HR authentication activation migration.
// This is intentionally unrelated to the retired 83→89 historical phases.
export const STAGING_AUTH_ACTIVATION_MIGRATION = Object.freeze([
  "20261219130000_hr_authentication_activation_source",
  "ac2b065a5f6b29d0bfd6b5eff73ebfcf404708b78029c272c90268d947e1f9a8",
]);

// SHA-256 of the reviewed, staging-specific reset candidate held in the
// restricted Plan B directory. Changing that SQL requires a new review.
export const STAGING_RESET_SQL_SHA256 = "94a315fc6c9860cc1d349c5883af7da7d25d7107a2914aca7e9a868da1eb87d1";

const expectedAdditiveAndPurge = Object.freeze([
  ...STAGING_ADDITIVE_MIGRATIONS,
  STAGING_PURGE_MIGRATION,
]);

function matches(rows, expected) {
  return rows.length === expected.length && expected.every(([name, checksum], index) =>
    rows[index]?.name === name && rows[index]?.checksum === checksum
  );
}

export function isAppliedStagingMigrationPlan(plan) {
  return ["apply-additive", "apply-purge", "apply-auth-activation"].includes(plan);
}

/** Admit only the rehearsed 83 -> 88 -> 89 staging ledger transitions. */
export function assertStagingMigrationPhase(phase, completedCount, pending) {
  if (!Array.isArray(pending) || pending.some(row => !row || typeof row.name !== "string" || typeof row.checksum !== "string")) {
    throw new Error("Staging migration phase requires a verified pending migration list.");
  }
  if (phase === "maintenance") {
    if (completedCount === 83 && matches(pending, expectedAdditiveAndPurge)) return "maintenance-only";
    throw new Error("Staging maintenance bootstrap requires the exact unchanged 83-migration baseline.");
  }
  if (phase === "additive") {
    if (completedCount === 83 && matches(pending, expectedAdditiveAndPurge)) return "apply-additive";
    if (completedCount === 88 && matches(pending, [STAGING_PURGE_MIGRATION])) return "additive-complete";
    if (completedCount === 89 && pending.length === 0) return "release-complete";
    throw new Error("Staging additive phase requires the exact reviewed 83-to-88 ledger transition.");
  }
  if (phase === "purge") {
    if (completedCount === 88 && matches(pending, [STAGING_PURGE_MIGRATION])) return "apply-purge";
    if (completedCount === 89 && pending.length === 0) return "release-complete";
    throw new Error("Staging purge phase requires the exact reviewed 88-to-89 ledger transition.");
  }
  if (phase === "auth-activation-maintenance") {
    if (completedCount === 96 && matches(pending, [STAGING_AUTH_ACTIVATION_MIGRATION])) return "maintenance-only";
    throw new Error("Staging auth activation maintenance requires the exact unchanged 96-migration baseline and approved pending migration.");
  }
  if (phase === "auth-activation-apply") {
    if (completedCount === 96 && matches(pending, [STAGING_AUTH_ACTIVATION_MIGRATION])) return "apply-auth-activation";
    if (completedCount === 97 && pending.length === 0) return "release-complete";
    throw new Error("Staging auth activation apply requires the exact reviewed 96-to-97 ledger transition.");
  }
  throw new Error("Staging migration phase must be additive or purge.");
}

/** Runtime attestations are required in addition to the external Render fence. */
export function assertStagingMigrationFence(phase, env) {
  assertStagingReleaseTarget(env);
  if (env.HR_STAGING_MIGRATION_PHASE !== phase ||
      env.HR_WORKERS_ENABLED !== "false" ||
      env.HR_STAGING_WRITERS_FENCED !== "true" ||
      env.HR_STAGING_OUTBOX_CRON_ID !== "crn-d9lrvgou01pc738ooh3g" ||
      env.HR_STAGING_OUTBOX_CRON_SUSPENDED !== "true" ||
      env.HR_STAGING_MAINTENANCE_MODE !== "true" ||
      !/^[a-f0-9]{64}$/i.test(String(env.HR_STAGING_FINAL_BACKUP_SHA256 ?? ""))) {
    throw new Error("Staging migration phase requires the approved service fence, suspended outbox cron, maintenance mode, and verified final backup receipt.");
  }
  if (phase === "purge" && String(env.HR_STAGING_RESET_SQL_SHA256 ?? "").toLowerCase() !== STAGING_RESET_SQL_SHA256) {
    throw new Error("Staging purge phase requires the checksum of the reviewed staging reset SQL.");
  }
  if (phase === "purge" && !/^[a-f0-9]{64}$/i.test(String(env.HR_STAGING_RESET_RECEIPT_SHA256 ?? ""))) {
    throw new Error("Staging purge phase requires the checksum of the completed operational reset receipt.");
  }
  if (!new Set(["maintenance", "auth-activation-maintenance"]).has(phase) && env.HR_STAGING_MAINTENANCE_DEPLOYMENT_VERIFIED !== "true") {
    throw new Error("Staging DDL phases require an independently verified maintenance-enabled deployment to be live before migrations run.");
  }
}

async function temporaryAdditiveSchema(root) {
  const directory = await mkdtemp(join(tmpdir(), "zentric-staging-additive-"));
  const migrations = join(directory, "migrations");
  await mkdir(migrations);
  await cp(join(root, "prisma", "schema.prisma"), join(directory, "schema.prisma"));
  await cp(join(root, "prisma", "migrations", "migration_lock.toml"), join(migrations, "migration_lock.toml"));
  for (const entry of expectedAdditiveAndPurge.slice(0, -1)) {
    await cp(join(root, "prisma", "migrations", entry[0]), join(migrations, entry[0]), { recursive: true });
  }
  await writeFile(join(directory, ".phase"), "additive\n", { flag: "wx" });
  return directory;
}

/** Apply only five additive migrations through Prisma; the purge is omitted from this schema. */
export async function runStagingMigrationPhase(phase, { root, completedCount, pending }) {
  const plan = assertStagingMigrationPhase(phase, completedCount, pending);
  if (plan !== "apply-additive" && plan !== "apply-purge" && plan !== "apply-auth-activation") return plan;

  let temporarySchema;
  try {
    const schemaPath = phase === "additive"
      ? (temporarySchema = await temporaryAdditiveSchema(root), join(temporarySchema, "schema.prisma"))
      : join(root, "prisma", "schema.prisma");
    const prismaCli = join(root, "node_modules", "prisma", "build", "index.js");
    const result = spawnSync(process.execPath, [prismaCli, "migrate", "deploy", "--schema", schemaPath], {
      cwd: root,
      env: process.env,
      stdio: "inherit",
      shell: false,
    });
    if (result.error || result.status !== 0) {
      throw new Error(`Staging ${phase} migration phase failed; inspect the protected deployment logs and resolve only a Prisma-recorded failed migration.`);
    }
    return plan;
  } finally {
    if (temporarySchema) await rm(temporarySchema, { recursive: true, force: true });
  }
}

export const STAGING_MIGRATION_SOURCE_ROOT = fileURLToPath(new URL("../", import.meta.url));

