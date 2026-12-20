import { describe, expect, it, vi } from "vitest";
import { checkStagingBackupHealth } from "../infra/cloudflare/staging-backup-monitor/worker.mjs";
import { retentionRulePlan } from "../scripts/hr-staging-backup-policy.mjs";

function memoryBucket() {
  const values = new Map<string, { body?: string; size: number; customMetadata: Record<string, string> }>();
  return {
    values,
    list: async ({ prefix }: { prefix: string }) => ({ objects: [...values.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })), truncated: false }),
    get: async (key: string) => {
      const item = values.get(key);
      return item?.body ? { json: async () => JSON.parse(item.body!) } : null;
    },
    head: async (key: string) => {
      const item = values.get(key);
      return item ? { size: item.size, customMetadata: item.customMetadata } : null;
    },
    put: async (key: string, body: string, options: { customMetadata: Record<string, string> }) => { values.set(key, { body, size: Buffer.byteLength(body), customMetadata: options.customMetadata }); },
  };
}

function r2Response(url: RequestInfo | URL) {
  const rules = retentionRulePlan();
  const path = String(url);
  const result = path.endsWith("/lock")
    ? { rules: rules.filter(rule => rule.lockDays).map(rule => ({ enabled: true, prefix: rule.prefix, condition: { type: "Age", maxAgeSeconds: rule.lockDays! * 86400 } })) }
    : path.endsWith("/lifecycle")
      ? { rules: rules.filter(rule => rule.expireDays).map(rule => ({ enabled: true, conditions: { prefix: rule.prefix }, deleteObjectsTransition: { condition: { type: "Age", maxAge: rule.expireDays! * 86400 } } })) }
      : { name: "zentric-staging-backups" };
  return new Response(JSON.stringify({ success: true, result }), { status: 200 });
}

const baseEnv = (bucket: ReturnType<typeof memoryBucket>) => ({
  BACKUP_BUCKET: bucket,
  BACKUP_BUCKET_NAME: "zentric-staging-backups",
  BACKUP_CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
  BACKUP_CLOUDFLARE_READ_TOKEN: "fixture-read-only-token",
  RESEND_API_KEY: "test-secret",
  BACKUP_ALERT_FROM: "alerts@example.invalid",
  BACKUP_ALERT_TO: "admin@example.invalid",
});

describe("Staging backup monitor", () => {
  it("alerts once per UTC day for a missing archive and overdue recovery evidence", async () => {
    const bucket = memoryBucket();
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => String(url).includes("api.cloudflare.com") ? r2Response(url) : new Response("{\"id\":\"mail_1\"}", { status: 200 }));
    const env = baseEnv(bucket);
    const options = { now: new Date("2026-12-20T05:00:00.000Z"), fetchImpl, logger: { info: vi.fn(), error: vi.fn() } };
    const first = await checkStagingBackupHealth(env, options);
    expect(first.status).toBe("alert-sent");
    expect(first.issueCodes).toEqual(["daily-backup-missing", "quarterly-restore-overdue", "annual-exercise-overdue"]);
    expect(await checkStagingBackupHealth(env, options)).toEqual({ status: "alert-already-sent", date: "2026-12-20", issueCodes: ["daily-backup-missing", "quarterly-restore-overdue", "annual-exercise-overdue"] });
    expect(fetchImpl.mock.calls.filter(([url]) => !String(url).includes("api.cloudflare.com"))).toHaveLength(1);
  });

  it("accepts only a successful daily receipt and same-day quarterly/annual restore evidence with exact R2 rules", async () => {
    const bucket = memoryBucket();
    const receipt = { environment: "staging", archiveClass: "daily", outcome: "success", verification: "read-back-size-and-sha256-passed", backupId: "staging-20270101", createdAt: "2027-01-01T01:00:00.000Z", objectKey: "archive", sha256: "a".repeat(64), bytes: 55 };
    bucket.values.set("database-archives/staging/receipts/2027-01-01/staging-20270101-daily.json", { body: JSON.stringify(receipt), size: 1, customMetadata: {} });
    bucket.values.set("archive", { size: 55, customMetadata: { sha256: receipt.sha256, backupid: receipt.backupId } });
    const evidence = { environment: "staging", outcome: "success", restoreVerification: "passed", verifiedAt: "2027-01-01T04:30:00.000Z", annualDisasterRecoveryExercise: "passed" };
    bucket.values.set("database-archives/staging/restore-evidence/2027-01-01/backup.json", { body: JSON.stringify(evidence), size: 1, customMetadata: {} });
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => r2Response(url));
    const result = await checkStagingBackupHealth(baseEnv(bucket), { now: new Date("2027-01-01T05:00:00.000Z"), fetchImpl, logger: { info: vi.fn(), error: vi.fn() } });
    expect(result).toEqual({ status: "healthy", date: "2027-01-01" });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("reports a changed retention policy as a health issue", async () => {
    const bucket = memoryBucket();
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      const response = r2Response(url);
      if (String(url).endsWith("/lock")) {
        return new Response(JSON.stringify({ success: true, result: { rules: [] } }), { status: 200 });
      }
      return response;
    });
    const result = await checkStagingBackupHealth(baseEnv(bucket), { now: new Date("2027-01-01T05:00:00.000Z"), fetchImpl, logger: { info: vi.fn(), error: vi.fn() } });
    expect(result.issueCodes).toContain("retention-configuration-invalid-or-unverifiable");
  });
});
