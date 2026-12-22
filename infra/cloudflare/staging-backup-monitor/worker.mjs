const DAY_MS = 86_400_000;
const PREFIX = "database-archives/staging/receipts/";
const RESTORE_PREFIX = "database-archives/staging/restore-evidence/";

async function listJson(bucket, prefix) {
  const values = [];
  let cursor;
  do {
    const page = await bucket.list({ prefix, cursor, limit: 1000 });
    for (const item of page.objects) {
      const object = await bucket.get(item.key);
      if (!object) continue;
      try { values.push({ key: item.key, value: await object.json() }); } catch { /* malformed evidence is not success */ }
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return values;
}

async function latestDailyReceipt(bucket, date, now) {
  for (const { value: receipt } of await listJson(bucket, `${PREFIX}${date}/`)) {
    if (!receipt || receipt.environment !== "staging" || receipt.archiveClass !== "daily" || receipt.outcome !== "success" || receipt.verification !== "read-back-size-and-sha256-passed") continue;
    if (!Number.isFinite(Date.parse(receipt.createdAt)) || receipt.createdAt.slice(0, 10) !== date || Date.parse(receipt.createdAt) > now.getTime()) continue;
    const archive = await bucket.head(receipt.objectKey);
    if (archive?.size === receipt.bytes && archive.customMetadata?.sha256 === receipt.sha256 && archive.customMetadata?.backupid === receipt.backupId) return receipt;
  }
  return null;
}

function mostRecentQuarterStart(now) {
  const month = Math.floor(now.getUTCMonth() / 3) * 3;
  return new Date(Date.UTC(now.getUTCFullYear(), month, 1));
}

function mostRecentAnnualStart(now) {
  return new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
}

async function restoreIssues(env, now) {
  const response = await env.EVIDENCE_WRITER.fetch("https://writer/status", {
    headers: { Authorization: "Bearer " + env.EVIDENCE_STATUS_SECRET }, redirect: "manual",
  });
  if (!response.ok) throw new Error("Evidence status unavailable");
  const results = await response.json();
  const failed = results.some(value => value?.environment === "staging" && value.outcome === "failed" && Number.isFinite(Date.parse(value.failedAt)));
  const evidence = results.filter(value => value?.environment === "staging" && value?.outcome === "success" && value?.restoreVerification === "passed" && Number.isFinite(Date.parse(value?.verifiedAt)));
  const dateFor = date => date.toISOString().slice(0, 10);
  const quarterDate = dateFor(mostRecentQuarterStart(now));
  const annualDate = dateFor(mostRecentAnnualStart(now));
  const quarterPassed = evidence.some(item => item.verifiedAt.slice(0, 10) === quarterDate);
  const annualPassed = evidence.some(item => item.verifiedAt.slice(0, 10) === annualDate && item.annualDisasterRecoveryExercise === "passed");
  return [
    ...(failed ? [{ code: "restore-failed" }] : []),
    ...(!quarterPassed ? [{ code: "quarterly-restore-overdue", dueDate: quarterDate }] : []),
    ...(!annualPassed ? [{ code: "annual-exercise-overdue", dueDate: annualDate }] : []),
  ];
}

async function retentionIssues(env) {
  if (!env.RETENTION_VERIFIER || !env.BACKUP_CLOUDFLARE_ACCOUNT_ID || !env.BACKUP_BUCKET_NAME || !env.RETENTION_CHECK_SECRET) return [{ code: "retention-configuration-unverifiable" }];
  const base = "https://zentric-staging-retention-verifier.yellow-thunder-d9d7.workers.dev";
  try {
    const read = async endpoint => {
      const response = await env.RETENTION_VERIFIER.fetch(`${base}/${endpoint || "bucket"}`, { redirect: "manual", cache: "no-store", headers: { Authorization: `Bearer ${env.RETENTION_CHECK_SECRET}`, Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error("not verified");
      const payload = await response.json();
      if (!payload.success || !payload.result) throw new Error("not verified");
      return payload.result;
    };
    const [bucket, lock, lifecycle] = await Promise.all([read(""), read("lock"), read("lifecycle")]);
    const required = [
      { prefix: "database-archives/staging/daily/", lockDays: 30, expireDays: 31 },
      { prefix: "database-archives/staging/weekly/", lockDays: 90, expireDays: 91 },
      { prefix: "database-archives/staging/monthly/", lockDays: 366, expireDays: 367 },
      { prefix: "database-archives/staging/pre-migration/", lockDays: 90, expireDays: 91 },
    ];
    if (bucket.accountId !== env.BACKUP_CLOUDFLARE_ACCOUNT_ID || bucket.name !== env.BACKUP_BUCKET_NAME) throw new Error("identity mismatch");
    for (const item of required) {
      const locks = (lock.rules ?? []).filter(rule => rule.enabled && item.prefix.startsWith(String(rule.prefix ?? "")));
      const expiries = (lifecycle.rules ?? []).filter(rule => rule.enabled && rule.deleteObjectsTransition && item.prefix.startsWith(String(rule.conditions?.prefix ?? "")));
      if (locks.length !== 1 || locks[0].prefix !== item.prefix || locks[0].condition?.type !== "Age" || Number(locks[0].condition.maxAgeSeconds) !== item.lockDays * 86400) throw new Error("lock mismatch");
      if (expiries.length !== 1 || expiries[0].conditions?.prefix !== item.prefix || expiries[0].deleteObjectsTransition?.condition?.type !== "Age" || Number(expiries[0].deleteObjectsTransition.condition.maxAge) !== item.expireDays * 86400) throw new Error("lifecycle mismatch");
    }
    const protectedPrefixes = ["database-archives/staging/receipts/", RESTORE_PREFIX, "database-archives/staging/monitor-state/"];
    for (const prefix of protectedPrefixes) {
      const coveringRules = (lifecycle.rules ?? []).filter(rule => {
        if (!rule.enabled || !rule.deleteObjectsTransition) return false;
        const configuredPrefix = String(rule.conditions?.prefix ?? "");
        return configuredPrefix && (prefix.startsWith(configuredPrefix) || configuredPrefix.startsWith(prefix));
      });
      if (coveringRules.length) throw new Error("protected evidence has an expiry rule");
    }
    return [];
  } catch {
    return [{ code: "retention-configuration-invalid-or-unverifiable" }];
  }
}

export async function checkStagingBackupHealth(env, { now = new Date(), fetchImpl = fetch, logger = console } = {}) {
  const date = now.toISOString().slice(0, 10);
  const issues = [];
  const statePrefix = "database-archives/staging/monitor-state/";
  const stateKey = statePrefix + "health-" + date + ".json";
  const yesterday = new Date(now.getTime() - DAY_MS).toISOString().slice(0, 10);
  let daily, previous = [];
  try {
    const prior = await env.BACKUP_BUCKET.get(statePrefix + "health-" + yesterday + ".json");
    const codes = prior ? (await prior.json()).issueCodes : [];
    if (Array.isArray(codes)) previous = codes;
    daily = await latestDailyReceipt(env.BACKUP_BUCKET, date, now);
    const marker = statePrefix + "archive-failures/";
    const since = Date.parse(yesterday + "T05:00:00Z");
    let failed = false;
    for (const day of [yesterday, date]) {
      let cursor;
      do {
        const page = await env.BACKUP_BUCKET.list({ prefix: marker + day, cursor });
        for (const item of page.objects) {
          const when = Date.parse(item.key.slice(marker.length, -5));
          if (when >= since && when <= now.getTime() && (!daily || when > Date.parse(daily.createdAt))) failed = true;
        }
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
    }
    if (failed) issues.push({ code: "backup-failed", dueDate: date });
    else if (!daily) issues.push({ code: "daily-backup-missing", dueDate: date });
  } catch { issues.push({ code: "backup-storage-unavailable" }); }
  const restore = await restoreIssues(env, now).catch(() => [{ code: "restore-evidence-unavailable" }]);
  issues.push(...restore, ...await retentionIssues(env));

  const outage = method => env.EVIDENCE_WRITER.fetch("https://writer/archive-outage", {
    method, headers: { Authorization: "Bearer " + env.EVIDENCE_STATUS_SECRET }, redirect: "manual",
  });
  const fallback = await outage("GET").then(r => r.ok ? r.json() : null).catch(() => null);
  if (fallback?.yesterday === true) previous = [...previous, "backup-storage-unavailable"];
  if (fallback?.today === true) return { status: "alert-already-sent", date, issueCodes: issues.map(issue => issue.code) };

  // Only report a recovery after a previous alert and affirmative evidence.
  const has = code => issues.some(issue => issue.code === code);
  const recovered = [];
  if (daily && !has("backup-failed") && !has("backup-storage-unavailable") &&
      previous.some(code => ["backup-failed", "daily-backup-missing", "backup-storage-unavailable"].includes(code))) recovered.push("daily-backup");
  if (!has("restore-evidence-unavailable")) {
    for (const code of ["restore-failed", "quarterly-restore-overdue", "annual-exercise-overdue"]) {
      if (previous.includes(code) && !has(code)) recovered.push(code === "restore-failed" ? "restore" : code.replace("-overdue", ""));
    }
  }
  if (!issues.length && !recovered.length) {
    logger.info(JSON.stringify({ event: "staging-database-backup-health-present", date }));
    return { status: "healthy", date };
  }

  if (!has("backup-storage-unavailable") && await env.BACKUP_BUCKET.head(stateKey)) return { status: "alert-already-sent", date, issueCodes: issues.map(issue => issue.code) };
  if (!env.RESEND_API_KEY || !env.BACKUP_ALERT_FROM || !env.BACKUP_ALERT_TO) throw new Error("Backup alert delivery is not configured.");
  const issueSummary = issues.map(issue => `${issue.code}${issue.dueDate ? ` (due ${issue.dueDate} UTC)` : ""}`).join("; ");
  const response = await fetchImpl("https://api.resend.com/emails", {
    method: "POST", redirect: "manual",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json", "Idempotency-Key": `zentric-staging-backup-health-${date}` },
    body: JSON.stringify({
      from: env.BACKUP_ALERT_FROM, to: [env.BACKUP_ALERT_TO],
      subject: "Zentric Staging backup " + (issues.length ? "health requires attention" : "recovery confirmed") + ": " + date + " UTC",
      text: [
        recovered.length ? "Recovery verified: " + recovered.join(", ") + "." : "",
        issues.length ? "Staging backup monitoring found: " + issueSummary + ". Check the Render Cron logs and protected R2 evidence." : "",
        "This notice contains no database or employee information.",
      ].filter(Boolean).join(" "),
    }),
  });
  if (!response.ok) {
    logger.error(JSON.stringify({ event: "staging-backup-alert-failed", date, status: response.status, issueCodes: issues.map(issue => issue.code) }));
    throw new Error("Resend did not accept the Staging backup health alert.");
  }
  const alert = { date, recovered, sentAt: now.toISOString(), issueCodes: issues.map(issue => issue.code), provider: "resend" };
  try {
    await env.BACKUP_BUCKET.put(stateKey, JSON.stringify(alert), { httpMetadata: { contentType: "application/json" }, customMetadata: { date, issueCodes: alert.issueCodes.join(",") } });
  } catch (error) {
    if (!has("backup-storage-unavailable") || !(await outage("POST")).ok) throw error;
  }
  if (issues.length) logger.error(JSON.stringify({ event: "staging-database-backup-health-issue", date, alertSent: true, issueCodes: alert.issueCodes }));
  if (recovered.length) logger.info(JSON.stringify({ event: "staging-backup-recovery", date, recovered }));
  return { status: "alert-sent", date, issueCodes: alert.issueCodes };
}

export const checkStagingDailyBackup = checkStagingBackupHealth;

export default {
  async scheduled(_controller, env, _context) {
    const now = new Date();
    if (now.getTime() - Date.parse(`${now.toISOString().slice(0, 10)}T05:00:00.000Z`) < 0) return;
    if (now.getTime() - Date.parse(`${now.toISOString().slice(0, 10)}T01:00:00.000Z`) > DAY_MS) throw new Error("Backup monitor scheduler fired outside its daily observation window.");
    await checkStagingBackupHealth(env, { now });
  },
};
