import { ListObjectsV2Command, GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { restoreRunKind, runStagingRestoreDrill } from "./hr-staging-restore-drill.mjs";
import { readAndVerifyStagingRetention } from "./hr-staging-backup-policy.mjs";
import { pathToFileURL } from "node:url";
import path from "node:path";

const fail = message => { throw new Error(message); };

async function readJson(client, bucket, key) {
  const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: AbortSignal.timeout(60_000) });
  const chunks = [];
  for await (const chunk of result.Body) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export async function executeStagingRestoreDrill(env = process.env, { now = new Date() } = {}) {
  if (env.APP_ENV !== "staging" || env.STAGING_RESTORE_CONFIRM !== "isolated-local-postgres18") fail("Isolated Staging restore confirmation is required.");
  restoreRunKind(now, env.STAGING_INITIAL_RESTORE_BACKUP_ID, env);
  if (!env.BACKUP_OBJECT_STORAGE_ENDPOINT || !env.BACKUP_OBJECT_STORAGE_BUCKET || !env.BACKUP_OBJECT_STORAGE_READ_ACCESS_KEY_ID || !env.BACKUP_OBJECT_STORAGE_READ_SECRET_ACCESS_KEY) fail("Protected Staging R2 access is not configured.");
  if (env.BACKUP_OBJECT_STORAGE_ACCESS_KEY_ID || env.BACKUP_OBJECT_STORAGE_SECRET_ACCESS_KEY || env.BACKUP_CLOUDFLARE_READ_TOKEN || !env.EVIDENCE_SUBMIT_SECRET || env.EVIDENCE_SUBMIT_SECRET.length < 32) fail("Restore credential isolation is required.");
  const bucket = env.BACKUP_OBJECT_STORAGE_BUCKET;
  if (bucket !== "zentric-staging-db-backups" || env.BACKUP_OBJECT_STORAGE_ENDPOINT !== "https://681d300eefd55d60551307f240378dcb.r2.cloudflarestorage.com") fail("Unexpected restore storage target.");
  const retention = await readAndVerifyStagingRetention({ accountId: env.BACKUP_CLOUDFLARE_ACCOUNT_ID, bucket, token: env.RETENTION_CHECK_SECRET });
  const client = new S3Client({ endpoint: env.BACKUP_OBJECT_STORAGE_ENDPOINT, region: env.BACKUP_OBJECT_STORAGE_REGION || "auto", forcePathStyle: true, credentials: { accessKeyId: env.BACKUP_OBJECT_STORAGE_READ_ACCESS_KEY_ID, secretAccessKey: env.BACKUP_OBJECT_STORAGE_READ_SECRET_ACCESS_KEY }, maxAttempts: 4 });
  try {
    const entries = [];
    let continuationToken;
    do {
      const response = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: "database-archives/staging/receipts/", ContinuationToken: continuationToken }), { abortSignal: AbortSignal.timeout(60_000) });
      entries.push(...(response.Contents ?? []).map(item => item.Key).filter(key => key?.endsWith("-daily.json")));
      continuationToken = response.IsTruncated ? response.NextContinuationToken : undefined;
    } while (continuationToken);
    if (!entries.length) fail("No completed Staging daily backup receipt is available for quarterly restoration.");
    const receipts = [];
    for (const key of entries) {
      const receipt = await readJson(client, bucket, key);
      if (receipt.outcome === "success" && receipt.archiveClass === "daily" && receipt.verification === "read-back-size-and-sha256-passed") receipts.push(receipt);
    }
    receipts.sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
    const receipt = receipts[0];
    if (!receipt || !Number.isFinite(Date.parse(receipt.createdAt)) || Date.parse(receipt.createdAt) > now.getTime() || now.getTime() - Date.parse(receipt.createdAt) > 36 * 60 * 60 * 1000) fail("The newest protected Staging backup is missing, invalid, or overdue.");
    const manifest = await readJson(client, bucket, receipt.manifestKey);
    if (manifest.storage?.bucket !== bucket || manifest.storage?.key !== receipt.objectKey || manifest.archiveClass !== "daily" || manifest.database?.name !== "zentric_analytics_staging" || manifest.backupId !== receipt.backupId || manifest.sha256 !== receipt.sha256 || manifest.bytes !== receipt.bytes || manifest.environment !== "staging") fail("Newest Staging archive manifest does not match its verified completion receipt.");
    const result = await runStagingRestoreDrill({ client, bucket, objectKey: receipt.objectKey, manifest, env, now });
    console.info(JSON.stringify({ status: "PASS", environment: "staging", backupId: result.backupId, evidenceKey: result.evidenceKey, durationMs: result.durationMs, reusedVerifiedRun: Boolean(result.reusedVerifiedRun), r2RetentionEvidenceSha256: retention.sha256 }));
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown isolated Staging restoration error.";
    console.error(`BLOCKED isolated Staging restore failed: ${message}`);
    throw error;
  } finally { client.destroy(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { await executeStagingRestoreDrill(); }
  catch {
    process.exitCode = 1;
    await recordRestoreFailure(process.env).catch(() => console.error("Staging restore failure marker unavailable."));
  }
}

// Submit no diagnostics, URLs, identifiers or database data. The Worker timestamps the failure.
export async function recordRestoreFailure(env, send = fetch) {
  if (env.APP_ENV !== "staging" || env.STAGING_RESTORE_CONFIRM !== "isolated-local-postgres18" ||
      env.DATABASE_URL || env.DIRECT_URL || env.MIGRATION_DATABASE_URL ||
      !env.EVIDENCE_SUBMIT_SECRET || env.EVIDENCE_SUBMIT_SECRET.length < 32) return;
  const response = await send("https://zentric-staging-evidence-writer.yellow-thunder-d9d7.workers.dev/restore-failure", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { Authorization: "Bearer " + env.EVIDENCE_SUBMIT_SECRET },
  });
  if (!response.ok) throw new Error("Failure report rejected.");
}
