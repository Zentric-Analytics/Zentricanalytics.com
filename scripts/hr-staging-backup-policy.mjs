import crypto from "node:crypto";

const DAY_MS = 24 * 60 * 60 * 1000;

export const stagingArchiveRetention = Object.freeze({ dailyDays: 30, weeklyDays: 90, monthlyCalendarMonths: 12, preMigrationDays: 90 });

function validDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("A valid UTC backup timestamp is required.");
  return date;
}

export function stagingArchiveClassesForDate(value) {
  const date = validDate(value);
  const classes = ["daily"];
  if (date.getUTCDay() === 0) classes.push("weekly");
  if (date.getUTCDate() === 1) classes.push("monthly");
  return classes;
}

export function stagingArchiveExpiresAt(value, archiveClass) {
  const date = validDate(value);
  if (archiveClass === "daily") date.setUTCDate(date.getUTCDate() + stagingArchiveRetention.dailyDays);
  else if (archiveClass === "weekly") date.setUTCDate(date.getUTCDate() + stagingArchiveRetention.weeklyDays);
  else if (archiveClass === "monthly") date.setUTCMonth(date.getUTCMonth() + stagingArchiveRetention.monthlyCalendarMonths);
  else if (archiveClass === "pre-migration") date.setUTCDate(date.getUTCDate() + stagingArchiveRetention.preMigrationDays);
  else throw new Error("Unsupported Staging backup retention class.");
  return date.toISOString();
}

export function stagingArchiveLifecycleExpiresAt(value, archiveClass) {
  const rule = retentionRulePlan().find(item => item.archiveClass === archiveClass);
  if (!rule?.expireDays) return null;
  const date = validDate(value);
  date.setUTCDate(date.getUTCDate() + rule.expireDays);
  return date.toISOString();
}

export function stagingReceiptKey(createdAt, archiveId, archiveClass) {
  const day = validDate(createdAt).toISOString().slice(0, 10);
  return `database-archives/staging/receipts/${day}/${archiveId}-${archiveClass}.json`;
}

export function stagingArchiveObjectKey(archiveClass, createdAt, fileName) {
  if (!["daily", "weekly", "monthly", "pre-migration"].includes(archiveClass)) throw new Error("Unsupported Staging backup retention class.");
  const date = validDate(createdAt);
  if (!/^hrms-db-staging-(?:[0-9]{8}|premigration-[0-9]{8}-[a-f0-9]{40})\.dump\.enc$/.test(String(fileName))) throw new Error("Invalid managed Staging archive name.");
  return `database-archives/staging/${archiveClass}/${date.getUTCFullYear()}/${String(date.getUTCMonth() + 1).padStart(2, "0")}/${date.toISOString().slice(0, 10)}/${fileName}`;
}

export function validateStagingArchiveTarget(env) {
  if (String(env.APP_ENV ?? "").trim().toLowerCase() !== "staging") throw new Error("Automated Staging archives require APP_ENV=staging.");
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL is required.");
  if (!env.BACKUP_EXPECTED_DATABASE_NAME || !env.BACKUP_EXPECTED_DATABASE_HOST) throw new Error("The expected Staging database name and private host are required.");
  let url;
  try { url = new URL(env.DATABASE_URL); } catch { throw new Error("DATABASE_URL is invalid."); }
  if (!/^postgres(?:ql)?:$/.test(url.protocol) || url.hostname !== env.BACKUP_EXPECTED_DATABASE_HOST || decodeURIComponent(url.pathname.slice(1)) !== env.BACKUP_EXPECTED_DATABASE_NAME) {
    throw new Error("Database target does not match the explicitly approved Staging identity.");
  }
  if (!env.BACKUP_OBJECT_STORAGE_ENDPOINT || !env.BACKUP_OBJECT_STORAGE_BUCKET || !env.BACKUP_OBJECT_STORAGE_ACCESS_KEY_ID || !env.BACKUP_OBJECT_STORAGE_SECRET_ACCESS_KEY) {
    throw new Error("Private object-storage configuration is required; local-only archives are not accepted.");
  }
  if (!env.BACKUP_CLOUDFLARE_ACCOUNT_ID || env.BACKUP_CLOUDFLARE_READ_TOKEN || !env.RETENTION_CHECK_SECRET) throw new Error("Read-only Cloudflare R2 retention verification is required before archives can be reported as successful.");
  let endpoint;
  try { endpoint = new URL(env.BACKUP_OBJECT_STORAGE_ENDPOINT); } catch { throw new Error("Backup object-storage endpoint is invalid."); }
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error("Backup object-storage endpoint must be a credential-free HTTPS URL.");
  if (!env.BACKUP_KEY_ENCRYPTION_PUBLIC_KEY_PEM || !env.BACKUP_KEY_REFERENCE) throw new Error("Independent backup key-wrapping configuration is required.");
  return { databaseHost: url.hostname, databaseName: decodeURIComponent(url.pathname.slice(1)), bucket: env.BACKUP_OBJECT_STORAGE_BUCKET, keyReference: env.BACKUP_KEY_REFERENCE, accountId: env.BACKUP_CLOUDFLARE_ACCOUNT_ID };
}

export function retentionRulePlan(prefix = "database-archives/staging") {
  return [
    { archiveClass: "daily", prefix: `${prefix}/daily/`, lockDays: 30, expireDays: 31 },
    { archiveClass: "weekly", prefix: `${prefix}/weekly/`, lockDays: 90, expireDays: 91 },
    // Twelve calendar months can include a leap day; retain for 366 days, then expire.
    { archiveClass: "monthly", prefix: `${prefix}/monthly/`, lockDays: 366, expireDays: 367 },
    { archiveClass: "pre-migration", prefix: `${prefix}/pre-migration/`, lockDays: 90, expireDays: 91 },
  ];
}

export async function readAndVerifyStagingRetention({ accountId, bucket, token, fetchImpl = fetch }) {
  if (!/^[a-f0-9]{32}$/i.test(String(accountId ?? "")) || !/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(String(bucket ?? "")) || !String(token ?? "")) {
    throw new Error("Read-only Cloudflare R2 retention verification configuration is incomplete.");
  }
  const base = "https://zentric-staging-retention-verifier.yellow-thunder-d9d7.workers.dev";
  const read = async endpoint => {
    const response = await fetchImpl(`${base}/${endpoint || "bucket"}`, { redirect: "error", cache: "no-store", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error("Cloudflare R2 retention configuration could not be verified.");
    const payload = await response.json();
    if (!payload.success || !payload.result) throw new Error("Cloudflare R2 retention configuration could not be verified.");
    return payload.result;
  };
  const [bucketInfo, lock, lifecycle] = await Promise.all([read(""), read("lock"), read("lifecycle")]);
  if (bucketInfo.name !== bucket || bucketInfo.accountId !== accountId) throw new Error("Cloudflare R2 account/bucket identity does not match the approved Staging backup target.");
  const requirements = retentionRulePlan();
  for (const required of requirements) {
    const lockMatches = (lock.rules ?? []).filter(rule => rule.enabled && required.prefix.startsWith(String(rule.prefix ?? "")));
    const lifecycleMatches = (lifecycle.rules ?? []).filter(rule => rule.enabled && rule.deleteObjectsTransition && required.prefix.startsWith(String(rule.conditions?.prefix ?? "")));
    const lockIsExact = lockMatches.length === 1 && lockMatches[0].prefix === required.prefix && lockMatches[0].condition?.type === "Age" && Number(lockMatches[0].condition.maxAgeSeconds) === required.lockDays * 86400;
    const lifecycleIsExact = lifecycleMatches.length === 1 && lifecycleMatches[0].conditions?.prefix === required.prefix && lifecycleMatches[0].deleteObjectsTransition?.condition?.type === "Age" && Number(lifecycleMatches[0].deleteObjectsTransition.condition.maxAge) === required.expireDays * 86400;
    if (!lockIsExact || !lifecycleIsExact) throw new Error(`Cloudflare R2 lock/lifecycle rules do not exactly and exclusively enforce approved ${required.archiveClass} retention.`);
  }
  const retainedPrefixes = [
    "database-archives/staging/receipts/",
    "database-archives/staging/restore-evidence/",
    "database-archives/staging/monitor-state/",
  ];
  const deletingRules = (lifecycle.rules ?? []).filter(rule => rule.enabled && rule.deleteObjectsTransition);
  for (const protectedPrefix of retainedPrefixes) {
    const coveringRules = deletingRules.filter(rule => {
      const rulePrefix = String(rule.conditions?.prefix ?? "");
      return rulePrefix && (protectedPrefix.startsWith(rulePrefix) || rulePrefix.startsWith(protectedPrefix));
    });
    if (coveringRules.length) throw new Error(`Cloudflare R2 lifecycle configuration could expire protected Staging ${protectedPrefix.includes("pre-migration") ? "pre-migration" : "recovery-evidence"} objects.`);
  }
  const evidence = {
    accountId,
    bucket,
    bucketProperties: { name: bucketInfo.name, jurisdiction: bucketInfo.jurisdiction ?? null, storageClass: bucketInfo.storage_class ?? null },
    verifiedAt: new Date().toISOString(),
    lockRules: (lock.rules ?? []).filter(rule => rule.enabled && requirements.some(required => rule.prefix === required.prefix)),
    lifecycleRules: (lifecycle.rules ?? []).filter(rule => rule.enabled && requirements.some(required => rule.conditions?.prefix === required.prefix)),
  };
  return { sha256: crypto.createHash("sha256").update(JSON.stringify(evidence)).digest("hex"), evidence };
}

export const stagingArchiveDayMs = DAY_MS;
