import { GetObjectCommand, HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { readAndVerifyStagingRetention, stagingArchiveExpiresAt, stagingArchiveLifecycleExpiresAt } from "./hr-staging-backup-policy.mjs";
import crypto from "node:crypto";

async function sha256Body(body) {
  const digest = crypto.createHash("sha256");
  let bytes = 0;
  for await (const chunk of body) { const value = Buffer.from(chunk); bytes += value.length; digest.update(value); }
  return { bytes, sha256: digest.digest("hex") };
}

async function readJson(client, bucket, key) {
  const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: AbortSignal.timeout(60_000) });
  const chunks = [];
  for await (const chunk of object.Body) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** Verify the exact real protected archive admitted by a guarded Staging migration. */
export async function verifyStagingFinalBackupReceipt(env = process.env, { client: clientOverride, fetchImpl = fetch, now = new Date() } = {}) {
  const expectedSha = String(env.HR_STAGING_FINAL_BACKUP_SHA256 ?? "").toLowerCase();
  const receiptKey = String(env.HR_STAGING_FINAL_BACKUP_RECEIPT_KEY ?? "");
  const sourceSha = String(env.HR_RELEASE_SOURCE_SHA ?? "").toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(expectedSha) || !/^database-archives\/staging\/receipts\/\d{4}-\d{2}-\d{2}\/staging-premigration-\d{8}-[a-f0-9]{40}-pre-migration\.json$/.test(receiptKey) || !/^[a-f0-9]{40}$/.test(sourceSha)) {
    throw new Error("Guarded Staging migration requires an exact SHA-256-indexed pre-migration archive receipt and release revision.");
  }
  const bucket = String(env.BACKUP_OBJECT_STORAGE_BUCKET ?? "");
  if (!bucket || !env.BACKUP_OBJECT_STORAGE_ENDPOINT || !env.BACKUP_OBJECT_STORAGE_READ_ACCESS_KEY_ID || !env.BACKUP_OBJECT_STORAGE_READ_SECRET_ACCESS_KEY) {
    throw new Error("Read-only protected Staging backup access is not configured for migration admission.");
  }
  const retention = await readAndVerifyStagingRetention({ accountId: env.BACKUP_CLOUDFLARE_ACCOUNT_ID, bucket, token: env.BACKUP_CLOUDFLARE_READ_TOKEN, fetchImpl });
  const client = clientOverride ?? new S3Client({ endpoint: env.BACKUP_OBJECT_STORAGE_ENDPOINT, region: env.BACKUP_OBJECT_STORAGE_REGION || "auto", forcePathStyle: true, credentials: { accessKeyId: env.BACKUP_OBJECT_STORAGE_READ_ACCESS_KEY_ID, secretAccessKey: env.BACKUP_OBJECT_STORAGE_READ_SECRET_ACCESS_KEY }, maxAttempts: 3 });
  try {
    const receipt = await readJson(client, bucket, receiptKey);
    if (receipt.environment !== "staging" || receipt.archiveClass !== "pre-migration" || receipt.outcome !== "success" || receipt.verification !== "read-back-size-and-sha256-passed" || receipt.sha256 !== expectedSha || receipt.retentionUntil !== stagingArchiveExpiresAt(receipt.createdAt, "pre-migration") || receipt.expiresAt !== stagingArchiveLifecycleExpiresAt(receipt.createdAt, "pre-migration") || !String(receipt.objectKey).startsWith("database-archives/staging/pre-migration/") || !String(receipt.manifestKey).startsWith("database-archives/staging/pre-migration/")) throw new Error("Pre-migration archive receipt does not match the guarded Staging release or its approved 90-day retention.");
    const manifest = await readJson(client, bucket, receipt.manifestKey);
    if (manifest.environment !== "staging" || manifest.backupId !== receipt.backupId || manifest.archiveClass !== "pre-migration" || manifest.sha256 !== expectedSha || manifest.bytes !== receipt.bytes || manifest.retentionUntil !== receipt.retentionUntil || manifest.expiresAt !== receipt.expiresAt || manifest.releaseSourceSha !== sourceSha || manifest.createdAt !== receipt.createdAt || manifest.storage?.bucket !== bucket || manifest.storage?.key !== receipt.objectKey || !/^[a-f0-9]{64}$/i.test(String(manifest.r2RetentionEvidenceSha256 ?? "")) || manifest.r2RetentionEvidence?.bucket !== bucket || manifest.outcome !== "success" || manifest.uploadVerification !== "read-back-size-and-sha256-passed") throw new Error("Pre-migration archive manifest does not match its protected receipt or approved release revision.");
    const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: receipt.objectKey }), { abortSignal: AbortSignal.timeout(60_000) });
    if (head.ContentLength !== receipt.bytes || head.Metadata?.sha256 !== expectedSha || head.Metadata?.backupid !== receipt.backupId) throw new Error("Protected pre-migration archive metadata does not match its receipt.");
    const stored = await client.send(new GetObjectCommand({ Bucket: bucket, Key: receipt.objectKey }), { abortSignal: AbortSignal.timeout(180_000) });
    const actual = await sha256Body(stored.Body);
    if (actual.bytes !== receipt.bytes || actual.sha256 !== expectedSha) throw new Error("Protected pre-migration archive failed live SHA-256 read-back verification.");
    const createdAt = Date.parse(receipt.createdAt);
    if (!Number.isFinite(createdAt) || createdAt > now.getTime()) throw new Error("Pre-migration archive timestamp is invalid or in the future.");
    return { backupId: receipt.backupId, receiptKey, objectKey: receipt.objectKey, sha256: actual.sha256, bytes: actual.bytes, createdAt: receipt.createdAt, releaseSourceSha: sourceSha, retentionEvidenceSha256: retention.sha256 };
  } finally { if (!clientOverride) client.destroy(); }
}
