import { describe, expect, it, vi } from "vitest";
import { checkStagingBackupHealth } from "../infra/cloudflare/staging-backup-monitor/worker.mjs";
import { retentionRulePlan, stagingReceiptKey } from "../scripts/hr-staging-backup-policy.mjs";

function memoryBucket() {
  const values = new Map<string, { body?: string; size: number; customMetadata: Record<string, string> }>();
  return {
    values,
    results: [] as object[],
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
      ? { rules: [{enabled: true, abortMultipartUploadsTransition: {}}, ...rules.filter(rule => rule.expireDays).map(rule => ({ enabled: true, conditions: { prefix: rule.prefix }, deleteObjectsTransition: { condition: { type: "Age", maxAge: rule.expireDays! * 86400 } } }))] }
      : { accountId: "a".repeat(32), name: "zentric-staging-backups" };
  return new Response(JSON.stringify({ success: true, result }), { status: 200 });
}

const baseEnv = (bucket: ReturnType<typeof memoryBucket>) => ({
  BACKUP_BUCKET: bucket,
  RETENTION_VERIFIER: { fetch: async (url: RequestInfo | URL) => r2Response(url) },
  EVIDENCE_STATUS_SECRET: "fixture",
  EVIDENCE_WRITER: { fetch: async () => Response.json(bucket.results) },
  BACKUP_BUCKET_NAME: "zentric-staging-backups",
  BACKUP_CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
  RETENTION_CHECK_SECRET: "fixture-read-only-token",
  RESEND_API_KEY: "test-secret",
  BACKUP_ALERT_FROM: "alerts@example.invalid",
  BACKUP_ALERT_TO: "admin@example.invalid",
});

describe("Staging backup monitor", () => {
  it("alerts once per UTC day for a missing archive and overdue recovery evidence", async () => {
    const bucket = memoryBucket();
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL) => new Response("{\"id\":\"mail_1\"}", { status: 200 }));
    const env = baseEnv(bucket);
    const options = { now: new Date("2026-12-20T05:00:00.000Z"), fetchImpl, logger: { info: vi.fn(), error: vi.fn() } };
    const first = await checkStagingBackupHealth(env, options);
    expect(first.status).toBe("alert-sent");
    expect(first.issueCodes).toEqual(["daily-backup-missing", "quarterly-restore-overdue", "annual-exercise-overdue"]);
    expect(await checkStagingBackupHealth(env, options)).toEqual({ status: "alert-already-sent", date: "2026-12-20", issueCodes: ["daily-backup-missing", "quarterly-restore-overdue", "annual-exercise-overdue"] });
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual(["https://api.resend.com/emails"]);
  });

  it("accepts only a successful daily receipt and same-day quarterly/annual restore evidence with exact R2 rules", async () => {
    const bucket = memoryBucket();
    const receipt = { environment: "staging", archiveClass: "daily", outcome: "success", verification: "read-back-size-and-sha256-passed", backupId: "staging-20270101", createdAt: "2027-01-01T01:00:00.000Z", objectKey: "archive", sha256: "a".repeat(64), bytes: 55 };
    const receiptKey = stagingReceiptKey(receipt.createdAt, receipt.backupId, receipt.archiveClass);
    expect(receiptKey).toBe("database-archives/staging/receipts/2027-01-01/staging-20270101-daily.json");
    bucket.values.set(receiptKey, { body: JSON.stringify(receipt), size: 1, customMetadata: {} });
    bucket.values.set("archive", { size: 55, customMetadata: { sha256: receipt.sha256, backupid: receipt.backupId } });
    const evidence = { environment: "staging", outcome: "success", restoreVerification: "passed", verifiedAt: "2027-01-01T04:30:00.000Z", annualDisasterRecoveryExercise: "passed" };
    bucket.results.push(evidence);
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => r2Response(url));
    const result = await checkStagingBackupHealth({ ...baseEnv(bucket), RETENTION_VERIFIER: { fetch: fetchImpl } }, { now: new Date("2027-01-01T05:00:00.000Z"), fetchImpl, logger: { info: vi.fn(), error: vi.fn() } });
    expect(result).toEqual({ status: "healthy", date: "2027-01-01" });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("rejects redirects for retention checks and alert submission without marking delivery", async () => {
    const bucket = memoryBucket();
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => Response.redirect("https://other.invalid/", 307));
    const logger = { info: vi.fn(), error: vi.fn() };
    await expect(checkStagingBackupHealth({ ...baseEnv(bucket), RETENTION_VERIFIER: { fetch: fetchImpl } }, { now: new Date("2026-12-20T05:00:00Z"), fetchImpl, logger }))
      .rejects.toThrow("Resend did not accept");
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    for (const [url, init] of fetchImpl.mock.calls) {
      expect(["zentric-staging-retention-verifier.yellow-thunder-d9d7.workers.dev", "api.resend.com"]).toContain(new URL(String(url)).hostname);
      expect(init?.redirect).toBe("manual");
    }
    expect(bucket.values.size).toBe(0);
  });

  it("fails closed without the binding and never forwards the retention secret to public fetch", async () => {
    const bucket = memoryBucket();
    const env = baseEnv(bucket);
    Reflect.deleteProperty(env, "RETENTION_VERIFIER");
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => new Response(null, { status: 200 }));
    const result = await checkStagingBackupHealth(env, { fetchImpl, logger: { info: vi.fn(), error: vi.fn() } });
    expect(result.issueCodes).toContain("retention-configuration-unverifiable");
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual(["https://api.resend.com/emails"]);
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
    const result = await checkStagingBackupHealth({ ...baseEnv(bucket), RETENTION_VERIFIER: { fetch: fetchImpl } }, { now: new Date("2027-01-01T05:00:00.000Z"), fetchImpl, logger: { info: vi.fn(), error: vi.fn() } });
    expect(result.issueCodes).toContain("retention-configuration-invalid-or-unverifiable");
  });
});

it("classifies reported failures, resolves each after verified success, and suppresses duplicates", async () => {
  const bucket = memoryBucket();
  const env = baseEnv(bucket);
  const messages: string[] = [];
  const fetchImpl = async (_url: RequestInfo | URL, init?: RequestInit) => {
    messages.push(String(init?.body));
    return Response.json({ id: "fixture" });
  };
  const check = (date: string) => checkStagingBackupHealth(env, { now: new Date(date + "T05:00:00Z"), fetchImpl, logger: {info:vi.fn(),error:vi.fn()} });
  const time = "2027-01-01T01:05:00.000Z";
  bucket.values.set("database-archives/staging/monitor-state/archive-failures/" + time + ".json", {size:1,customMetadata:{}});
  bucket.results.push({environment:"staging",outcome:"failed",failedAt:time});
  const first = await check("2027-01-01");
  expect(first.issueCodes).toContain("backup-failed");
  expect(first.issueCodes).toContain("restore-failed");
  expect(first.issueCodes).not.toContain("daily-backup-missing");
  expect((await check("2027-01-01")).status).toBe("alert-already-sent");
  bucket.results.splice(0,1,{environment:"staging",outcome:"success",restoreVerification:"passed",verifiedAt:"2027-01-01T06:00:00Z",annualDisasterRecoveryExercise:"passed"});
  const receipt = {environment:"staging",archiveClass:"daily",outcome:"success",verification:"read-back-size-and-sha256-passed",backupId:"staging-20270102",createdAt:"2027-01-02T01:00:00Z",objectKey:"archive",sha256:"a".repeat(64),bytes:55};
  bucket.values.set(stagingReceiptKey(receipt.createdAt,receipt.backupId,"daily"),{body:JSON.stringify(receipt),size:1,customMetadata:{}});
  bucket.values.set("archive",{size:55,customMetadata:{sha256:receipt.sha256,backupid:receipt.backupId}});
  expect((await check("2027-01-02")).status).toBe("alert-sent");
  expect(messages[1]).toContain("recovery confirmed");
  expect(messages[1]).toContain("Recovery verified: daily-backup, restore");
  expect((await check("2027-01-02")).status).toBe("alert-already-sent");
  expect(messages).toHaveLength(2);
});

it("remembers an accepted storage outage alert when the archive bucket cannot read or write", async () => {
  const bucket = memoryBucket();
  let alerted = false, tomorrow = false;
  const env = { ...baseEnv(bucket), EVIDENCE_WRITER: { fetch: async (url:RequestInfo|URL, init?:RequestInit) => {
    if (String(url).endsWith("/status")) return Response.json([]);
    if (init?.method === "POST") alerted = true;
    return Response.json({ today: alerted && !tomorrow, yesterday: alerted && tomorrow });
  } } };
  const fail = async () => { throw Error("storage offline"); };
  const offline = { ...env, BACKUP_BUCKET:{get:fail,put:fail,head:fail} };
  const fetchImpl = vi.fn(async () => Response.json({id:"fixture"}));
  const opts = { now:new Date("2027-01-02T05:00:00Z"), fetchImpl, logger:{info:vi.fn(),error:vi.fn()} };
  expect((await checkStagingBackupHealth(offline,opts)).issueCodes).toContain("backup-storage-unavailable");
  expect(alerted).toBe(true);
  expect((await checkStagingBackupHealth(offline,opts)).status).toBe("alert-already-sent");
  expect(fetchImpl).toHaveBeenCalledTimes(1);

  tomorrow = true;
  const receipt = {environment:"staging",archiveClass:"daily",outcome:"success",verification:"read-back-size-and-sha256-passed",backupId:"staging-20270103",createdAt:"2027-01-03T01:00:00Z",objectKey:"daily",sha256:"a".repeat(64),bytes:55};
  bucket.values.set(stagingReceiptKey(receipt.createdAt,receipt.backupId,"daily"),{body:JSON.stringify(receipt),size:1,customMetadata:{}});
  bucket.values.set("daily",{size:55,customMetadata:{sha256:receipt.sha256,backupid:receipt.backupId}});
  const mail = vi.fn(async (_url:RequestInfo|URL, init?:RequestInit) => {
    expect(String(init?.body)).toContain("Recovery verified: daily-backup");
    return Response.json({id:"fixture"});
  });
  await checkStagingBackupHealth(env,{...opts,now:new Date("2027-01-03T05:00:00Z"),fetchImpl:mail});
  expect(mail).toHaveBeenCalledTimes(1);
});
