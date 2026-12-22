import fsPromises from "node:fs/promises";
import { vi } from "vitest";
import { describe, expect, it } from "vitest";
import { isAnnualDisasterRecoveryDate, isQuarterlyRestoreDate, restoreRunKind, runStagingRestoreDrill } from "../scripts/hr-staging-restore-drill.mjs";
import { verifyStagingFinalBackupReceipt } from "../scripts/hr-staging-final-backup-receipt.mjs";
import { Readable } from "node:stream";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readAndVerifyStagingRetention, retentionRulePlan, stagingArchiveClassesForDate, stagingArchiveExpiresAt, stagingArchiveLifecycleExpiresAt, stagingArchiveObjectKey, validateStagingArchiveTarget } from "../scripts/hr-staging-backup-policy.mjs";

const validEnv = {
  APP_ENV: "staging",
  DATABASE_URL: "postgresql://backup:secret@dpg-staging.internal:5432/zentric_analytics_staging",
  BACKUP_EXPECTED_DATABASE_NAME: "zentric_analytics_staging",
  BACKUP_EXPECTED_DATABASE_HOST: "dpg-staging.internal",
  BACKUP_OBJECT_STORAGE_ENDPOINT: "https://account.r2.cloudflarestorage.com",
  BACKUP_OBJECT_STORAGE_BUCKET: "zentric-hrms-staging-private",
  BACKUP_OBJECT_STORAGE_ACCESS_KEY_ID: "fixture",
  BACKUP_OBJECT_STORAGE_SECRET_ACCESS_KEY: "fixture",
  BACKUP_CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
  RETENTION_CHECK_SECRET: "fixture-read-only-token",
  BACKUP_KEY_ENCRYPTION_PUBLIC_KEY_PEM: "public-key-fixture",
  BACKUP_KEY_REFERENCE: "staging-backup-key-2026-01",
};

describe("Staging archive policy", () => {
  it("pins initial drills to today's archive without overriding the quarterly schedule", () => {
    const date = new Date("2026-12-20T05:00:00Z");
    const id = "staging-20261220";
    const env = { STAGING_INITIAL_RESTORE_BACKUP_ID: id };
    expect(restoreRunKind(date, id, env)).toBe("initial");
    expect(() => restoreRunKind(date, id, {})).toThrow(/explicit match/);
    expect(() => restoreRunKind(date, "staging-20261219", env)).toThrow(/explicit match/);
    expect(() => restoreRunKind(new Date("2026-12-21Z"), id, env)).toThrow(/explicit match/);
    expect(restoreRunKind(new Date("2027-01-01Z"), "staging-20270101", env)).toBe("quarterly");
    expect(() => restoreRunKind(date, id, { ...env, DATABASE_URL: "forbidden" })).toThrow(/forbidden/);
  });
  it("schedules quarterly restores and a distinct annual DR exercise in UTC", () => {
    expect(isQuarterlyRestoreDate("2027-01-01T01:00:00Z")).toBe(true);
    expect(isQuarterlyRestoreDate("2027-02-01T01:00:00Z")).toBe(false);
    expect(isQuarterlyRestoreDate("2027-04-01T01:00:00Z")).toBe(true);
    expect(isAnnualDisasterRecoveryDate("2027-01-01T01:00:00Z")).toBe(true);
    expect(isAnnualDisasterRecoveryDate("2027-04-01T01:00:00Z")).toBe(false);
  });
  it("assigns daily, Sunday weekly, and first-of-month classes in UTC", () => {
    expect(stagingArchiveClassesForDate("2026-12-20T01:00:00.000Z")).toEqual(["daily", "weekly"]);
    expect(stagingArchiveClassesForDate("2027-02-01T01:00:00.000Z")).toEqual(["daily", "monthly"]);
    expect(stagingArchiveClassesForDate("2026-12-21T01:00:00.000Z")).toEqual(["daily"]);
  });

  it("uses exact 30/90/366 day expiry", () => {
    expect(stagingArchiveExpiresAt("2026-12-01T01:00:00Z", "daily")).toBe("2026-12-31T01:00:00.000Z");
    expect(stagingArchiveExpiresAt("2026-12-01T01:00:00Z", "weekly")).toBe("2027-03-01T01:00:00.000Z");
    expect(stagingArchiveExpiresAt("2027-01-01T01:00:00Z", "monthly")).toBe("2028-01-02T01:00:00.000Z");
    expect(stagingArchiveExpiresAt("2026-12-01T01:00:00Z", "pre-migration")).toBe("2027-03-01T01:00:00.000Z");
    expect(stagingArchiveLifecycleExpiresAt("2026-12-01T01:00:00Z", "daily")).toBe("2027-01-01T01:00:00.000Z");
    expect(stagingArchiveLifecycleExpiresAt("2026-12-01T01:00:00Z", "pre-migration")).toBe("2027-03-02T01:00:00.000Z");
  });

  it("places archives under a Staging-only retention prefix", () => {
    expect(stagingArchiveObjectKey("weekly", "2026-12-20T01:00:00Z", "hrms-db-staging-20261220.dump.enc"))
      .toBe("database-archives/staging/weekly/2026/12/2026-12-20/hrms-db-staging-20261220.dump.enc");
    expect(stagingArchiveObjectKey("pre-migration", "2026-12-20T01:00:00Z", `hrms-db-staging-premigration-20261220-${"a".repeat(40)}.dump.enc`))
      .toContain("/pre-migration/");
    expect(() => stagingArchiveObjectKey("production", "2026-12-20T01:00:00Z", "hrms-db-staging-20261220.dump.enc")).toThrow();
  });

  it("rejects Production, wrong-database, external host and local-only configurations", () => {
    expect(() => validateStagingArchiveTarget({ ...validEnv, APP_ENV: "production" })).toThrow("APP_ENV=staging");
    expect(() => validateStagingArchiveTarget({ ...validEnv, DATABASE_URL: validEnv.DATABASE_URL.replace("dpg-staging.internal", "prod.example") })).toThrow("approved Staging identity");
    expect(() => validateStagingArchiveTarget({ ...validEnv, DATABASE_URL: validEnv.DATABASE_URL.replace("zentric_analytics_staging", "other") })).toThrow("approved Staging identity");
    expect(() => validateStagingArchiveTarget({ ...validEnv, BACKUP_OBJECT_STORAGE_BUCKET: "" })).toThrow("local-only archives are not accepted");
  });

  it("points both Render jobs and the Cloudflare monitor at the provisioned private backup bucket", () => {
    const blueprint = readFileSync(new URL("../render.staging-backup.example.yaml", import.meta.url), "utf8");
    const workerConfig = readFileSync(new URL("../infra/cloudflare/staging-backup-monitor/wrangler.toml", import.meta.url), "utf8");
    const blueprintBuckets = [...blueprint.matchAll(/key: BACKUP_OBJECT_STORAGE_BUCKET\s+value: ([^\r\n]+)/g)].map(match => match[1].trim());
    expect(blueprintBuckets).toEqual(["zentric-staging-db-backups", "zentric-staging-db-backups"]);
    expect(workerConfig).toContain('bucket_name = "zentric-staging-db-backups"');
    expect(blueprint).toContain('name: "Zentric Analytics-Staging"');
    expect(blueprint).toContain("property: connectionString");
    expect(blueprint).toContain("property: host");
    expect(blueprint).not.toMatch(/key: DATABASE_URL\s+sync: false/);
    expect(blueprint).toContain("dockerCommand: yarn hr:staging-database-archive");
    expect(blueprint).toContain("dockerCommand: yarn hr:staging-restore-drill");
    expect(blueprint).not.toMatch(/startCommand:/);
  });

  it("isolates lifecycle and lock rules by retention prefix", () => {
    expect(retentionRulePlan().map(({ archiveClass, lockDays, expireDays }) => [archiveClass, lockDays, expireDays])).toEqual([
      ["daily", 30, 31], ["weekly", 90, 91], ["monthly", 366, 367], ["pre-migration", 90, 91],
    ]);
  });

  it("reads and verifies the exact live lock and lifecycle rules", async () => {
    const lock = { rules: retentionRulePlan().filter(rule => rule.lockDays).map(rule => ({ enabled: true, prefix: rule.prefix, condition: { type: "Age", maxAgeSeconds: rule.lockDays! * 86400 } })) };
    const lifecycle = { rules: retentionRulePlan().filter(rule => rule.expireDays).map(rule => ({ enabled: true, conditions: { prefix: rule.prefix }, deleteObjectsTransition: { condition: { type: "Age", maxAge: rule.expireDays! * 86400 } } })) };
    const fetchImpl = async (url: RequestInfo | URL) => ({ ok: true, json: async () => ({ success: true, result: String(url).endsWith("/lock") ? lock : String(url).endsWith("/lifecycle") ? lifecycle : { accountId: "a".repeat(32), name: "zentric-staging-backups", jurisdiction: "default", storage_class: "Standard" } }) }) as Response;
    const result = await readAndVerifyStagingRetention({ accountId: "a".repeat(32), bucket: "zentric-staging-backups", token: "secret", fetchImpl });
    expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.evidence.bucket).toBe("zentric-staging-backups");
  });

  it("blocks when even one required retention rule is missing", async () => {
    const lock = { rules: retentionRulePlan().filter(rule => rule.lockDays && rule.archiveClass !== "weekly").map(rule => ({ enabled: true, prefix: rule.prefix, condition: { type: "Age", maxAgeSeconds: rule.lockDays! * 86400 } })) };
    const lifecycle = { rules: retentionRulePlan().filter(rule => rule.expireDays).map(rule => ({ enabled: true, conditions: { prefix: rule.prefix }, deleteObjectsTransition: { condition: { type: "Age", maxAge: rule.expireDays! * 86400 } } })) };
    const fetchImpl = async (url: RequestInfo | URL) => ({ ok: true, json: async () => ({ success: true, result: String(url).endsWith("/lock") ? lock : String(url).endsWith("/lifecycle") ? lifecycle : { accountId: "a".repeat(32), name: "zentric-staging-backups" } }) }) as Response;
    await expect(readAndVerifyStagingRetention({ accountId: "a".repeat(32), bucket: "zentric-staging-backups", token: "secret", fetchImpl })).rejects.toThrow("weekly retention");
  });

  it("blocks any broad lifecycle expiry that reaches pre-migration archives or recovery evidence", async () => {
    const rules = retentionRulePlan();
    const lock = { rules: rules.filter(rule => rule.lockDays).map(rule => ({ enabled: true, prefix: rule.prefix, condition: { type: "Age", maxAgeSeconds: rule.lockDays! * 86400 } })) };
    const lifecycle = { rules: [
      ...rules.filter(rule => rule.expireDays).map(rule => ({ enabled: true, conditions: { prefix: rule.prefix }, deleteObjectsTransition: { condition: { type: "Age", maxAge: rule.expireDays! * 86400 } } })),
      { enabled: true, conditions: { prefix: "database-archives/staging/pre-migration/" }, deleteObjectsTransition: { condition: { type: "Age", maxAge: 10 * 86400 } } },
    ] };
    const fetchImpl = async (url: RequestInfo | URL) => ({ ok: true, json: async () => ({ success: true, result: String(url).endsWith("/lock") ? lock : String(url).endsWith("/lifecycle") ? lifecycle : { accountId: "a".repeat(32), name: "zentric-staging-backups" } }) }) as Response;
    await expect(readAndVerifyStagingRetention({ accountId: "a".repeat(32), bucket: "zentric-staging-backups", token: "secret", fetchImpl })).rejects.toThrow("pre-migration");
  });

  it("admits a migration only with a real matching immutable archive receipt and object bytes", async () => {
    const bytes = Buffer.from("encrypted staging archive fixture");
    const archiveSha = createHash("sha256").update(bytes).digest("hex");
    const releaseSha = "b".repeat(40);
    const receiptKey = `database-archives/staging/receipts/2026-12-20/staging-premigration-20261220-${releaseSha}-pre-migration.json`;
    const receipt = { environment: "staging", archiveClass: "pre-migration", backupId: `staging-premigration-20261220-${releaseSha}`, outcome: "success", verification: "read-back-size-and-sha256-passed", sha256: archiveSha, bytes: bytes.length, retentionUntil: "2027-03-20T01:00:00.000Z", expiresAt: "2027-03-21T01:00:00.000Z", createdAt: "2026-12-20T01:00:00.000Z", manifestKey: "database-archives/staging/pre-migration/manifest", objectKey: "database-archives/staging/pre-migration/archive" };
    const manifest = { environment: "staging", backupId: receipt.backupId, archiveClass: "pre-migration", sha256: archiveSha, bytes: bytes.length, retentionUntil: receipt.retentionUntil, expiresAt: receipt.expiresAt, releaseSourceSha: releaseSha, outcome: "success", uploadVerification: "read-back-size-and-sha256-passed", createdAt: receipt.createdAt, storage: { bucket: "zentric-staging-backups", key: receipt.objectKey }, r2RetentionEvidenceSha256: "c".repeat(64), r2RetentionEvidence: { bucket: "zentric-staging-backups" } };
    const client = { send: async (command: { constructor: { name: string }; input: { Key?: string } }) => {
      if (command.constructor.name === "GetObjectCommand") {
        const value = command.input.Key === receiptKey ? receipt : command.input.Key === receipt.manifestKey ? manifest : null;
        return { Body: Readable.from([value ? Buffer.from(JSON.stringify(value)) : bytes]) };
      }
      if (command.constructor.name === "HeadObjectCommand") return { ContentLength: bytes.length, Metadata: { sha256: archiveSha, backupid: receipt.backupId } };
      throw new Error("Unexpected mock command");
    } };
    const rules = retentionRulePlan();
    const fetchImpl = async (url: RequestInfo | URL) => ({ ok: true, json: async () => ({ success: true, result: String(url).endsWith("/lock")
      ? { rules: rules.filter(rule => rule.lockDays).map(rule => ({ enabled: true, prefix: rule.prefix, condition: { type: "Age", maxAgeSeconds: rule.lockDays! * 86400 } })) }
      : String(url).endsWith("/lifecycle")
        ? { rules: rules.filter(rule => rule.expireDays).map(rule => ({ enabled: true, conditions: { prefix: rule.prefix }, deleteObjectsTransition: { condition: { type: "Age", maxAge: rule.expireDays! * 86400 } } })) }
        : { accountId: "a".repeat(32), name: "zentric-staging-backups" } }) }) as Response;
    const verified = await verifyStagingFinalBackupReceipt({
      APP_ENV: "staging", HR_RELEASE_SOURCE_SHA: releaseSha, HR_STAGING_FINAL_BACKUP_SOURCE_SHA: releaseSha,
      HR_STAGING_FINAL_BACKUP_SHA256: archiveSha, HR_STAGING_FINAL_BACKUP_RECEIPT_KEY: receiptKey,
      BACKUP_OBJECT_STORAGE_BUCKET: "zentric-staging-backups", BACKUP_OBJECT_STORAGE_ENDPOINT: "https://example.r2.cloudflarestorage.com",
      BACKUP_OBJECT_STORAGE_READ_ACCESS_KEY_ID: "fixture", BACKUP_OBJECT_STORAGE_READ_SECRET_ACCESS_KEY: "fixture",
      BACKUP_CLOUDFLARE_ACCOUNT_ID: "a".repeat(32), RETENTION_CHECK_SECRET: "fixture",
    }, { client, fetchImpl });
    expect(verified.sha256).toBe(archiveSha);
    expect(verified.releaseSourceSha).toBe(releaseSha);
  });
});

it("fails closed on cleanup failure without submitting evidence", async () => {
  const temp = vi.spyOn(fsPromises,"mkdtemp").mockResolvedValue("fixture" as never);
  const remove = vi.spyOn(fsPromises,"rm").mockRejectedValue(new Error("fixture"));
  const send = vi.spyOn(globalThis,"fetch").mockRejectedValue(new Error("unexpected request"));
  try {
    await expect(runStagingRestoreDrill({
      client:{send:async()=>{throw Error("fixture read failed");}}, bucket:"fixture",objectKey:"fixture",
      manifest:{backupId:"staging-20270101",encryption:{keyEnvelope:{keyReference:"test"}}},
      env:{APP_ENV:"staging",STAGING_RESTORE_CONFIRM:"isolated-local-postgres18",BACKUP_KEY_REFERENCE:"test",BACKUP_KEY_ENCRYPTION_PRIVATE_KEY_PEM:"fixture"},
      now:new Date("2027-01-01T04:00:00Z"),
    })).rejects.toThrow("Restore workspace cleanup failed");
    expect(remove).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  } finally {
    temp.mockRestore();
    remove.mockRestore();
    send.mockRestore();
  }
});
