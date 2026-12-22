import crypto from "node:crypto";
import fs from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { PrismaClient } from "@prisma/client";
import { readAndVerifyStagingRetention, stagingArchiveClassesForDate, stagingArchiveExpiresAt, stagingArchiveLifecycleExpiresAt, stagingArchiveObjectKey, stagingReceiptKey, validateStagingArchiveTarget } from "./hr-staging-backup-policy.mjs";

const fail = (message) => { throw new Error(message); };
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");
async function hashBody(body) {
  const digest = crypto.createHash("sha256");
  let bytes = 0;
  for await (const chunk of body) { const data = Buffer.from(chunk); bytes += data.length; digest.update(data); }
  return { bytes, sha256: digest.digest("hex") };
}

async function readJsonObject(client, bucket, key) {
  try {
    const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: AbortSignal.timeout(120_000) });
    const chunks = [];
    for await (const chunk of result.Body) chunks.push(Buffer.from(chunk));
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (error) {
    if (error?.$metadata?.httpStatusCode === 404 || error?.name === "NoSuchKey" || error?.name === "NotFound") return null;
    throw error;
  }
}

async function verifyStoredArchive(client, bucket, key, expected) {
  const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: AbortSignal.timeout(120_000) });
  if (head.ContentLength !== expected.bytes || head.Metadata?.sha256 !== expected.sha256 || head.Metadata?.backupid !== expected.backupId) return false;
  const stored = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: AbortSignal.timeout(120_000) });
  const storedHash = await hashBody(stored.Body);
  return storedHash.bytes === expected.bytes && storedHash.sha256 === expected.sha256;
}

export async function executeStagingDatabaseArchive(env = process.env, { now = new Date(), pgDump = env.PG_DUMP_BIN || "pg_dump" } = {}) {
  const target = validateStagingArchiveTarget(env);
  const mode = env.STAGING_BACKUP_MODE || "scheduled";
  if (!new Set(["scheduled", "pre-migration"]).has(mode)) fail("STAGING_BACKUP_MODE must be scheduled or pre-migration.");
  if (env.BACKUP_EXECUTION_CONFIRM !== (mode === "scheduled" ? "staging-scheduled-backup" : "staging-pre-migration-backup")) fail("The Staging backup execution confirmation is missing.");
  if (mode === "pre-migration" && !/^[a-f0-9]{40}$/i.test(String(env.HR_RELEASE_SOURCE_SHA ?? ""))) fail("Pre-migration archives require the approved release source revision.");
  if (mode === "scheduled" && (now.getUTCHours() < 0 || now.getUTCHours() > 23)) fail("Invalid UTC schedule time.");

  const rsaKey = crypto.createPublicKey(env.BACKUP_KEY_ENCRYPTION_PUBLIC_KEY_PEM);
  if (rsaKey.asymmetricKeyType !== "rsa" || (rsaKey.asymmetricKeyDetails?.modulusLength ?? 0) < 3072) fail("Backup key wrapping requires an RSA public key of at least 3072 bits.");
  const dataKey = crypto.randomBytes(32);
  const wrappedKey = crypto.publicEncrypt({ key: rsaKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, dataKey);
  const keyEnvelope = { algorithm: "RSA-OAEP-SHA256", keyReference: target.keyReference, wrappedKeyBase64: wrappedKey.toString("base64") };

  const dbUrl = new URL(env.DATABASE_URL);
  const prisma = new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } } });
  let tempRoot;
  let dumpProcess;
  let client;
  try {
    const retention = await readAndVerifyStagingRetention({ accountId: target.accountId, bucket: target.bucket, token: env.RETENTION_CHECK_SECRET });
    const [identityRows, migrationRows] = await Promise.all([
      prisma.$queryRaw`SELECT current_database() AS "databaseName", current_setting('server_version') AS "postgresVersion", inet_server_addr()::text AS "serverAddress", pg_database_size(current_database()) AS "databaseBytes"`,
      prisma.$queryRaw`SELECT migration_name AS name, checksum FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`,
    ]);
    const identity = identityRows[0];
    if (!identity || identity.databaseName !== target.databaseName || identity.postgresVersion.split(".")[0] !== "18" || !Number.isSafeInteger(Number(identity.databaseBytes)) || Number(identity.databaseBytes) <= 0) fail("Connected Staging database identity/version/size does not match the approved target.");
    if (!Array.isArray(migrationRows) || migrationRows.length < 1) fail("The Staging migration ledger is unavailable.");

    const createdAt = now.toISOString();
    const scheduledClasses = mode === "scheduled" ? stagingArchiveClassesForDate(createdAt) : ["pre-migration"];
    const datePart = createdAt.slice(0, 10).replaceAll("-", "");
    // One canonical daily run identity makes scheduler retries deterministic.
    // Conditional object creation below prevents duplicate runs from replacing
    // an archive, manifest, or receipt that has already been stored.
    const releaseRef = String(env.HR_RELEASE_SOURCE_SHA ?? "").toLowerCase();
    const archiveFile = mode === "scheduled"
      ? `hrms-db-staging-${datePart}.dump.enc`
      : `hrms-db-staging-premigration-${datePart}-${releaseRef}.dump.enc`;
    const archiveId = mode === "scheduled" ? `staging-${datePart}` : `staging-premigration-${datePart}-${releaseRef}`;
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "zentric-staging-backup-"));
    const partial = path.join(tempRoot, `${archiveFile}.partial`);
    const archivePath = path.join(tempRoot, archiveFile);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", dataKey, iv);
    const clearDigest = crypto.createHash("sha256");
    const encryptedDigest = crypto.createHash("sha256");
    const hashCleartext = new Transform({ transform(chunk, _encoding, callback) { clearDigest.update(chunk); callback(null, chunk); } });
    cipher.on("data", chunk => encryptedDigest.update(chunk));
    const dumpEnv = {
      PATH: env.PATH,
      HOME: env.HOME,
      PGPASSWORD: decodeURIComponent(dbUrl.password),
      PGCONNECT_TIMEOUT: env.PGCONNECT_TIMEOUT || "15",
      PGSSLMODE: "require",
      PGAPPNAME: "zentric-staging-backup",
    };
    dumpProcess = spawn(pgDump, ["--format=custom", "--compress=6", "--no-owner", "--no-acl", "--host", dbUrl.hostname, "--port", dbUrl.port || "5432", "--username", decodeURIComponent(dbUrl.username), "--dbname", decodeURIComponent(dbUrl.pathname.slice(1))], {
      stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
      env: dumpEnv,
    });
    const timeoutMs = Math.min(Math.max(Number(env.STAGING_BACKUP_TIMEOUT_MS) || 3_300_000, 60_000), 3_600_000);
    let didTimeout = false;
    const timer = setTimeout(() => { didTimeout = true; dumpProcess.kill("SIGTERM"); }, timeoutMs);
    const exited = new Promise((resolve, reject) => dumpProcess.once("error", reject).once("close", code => code === 0 ? resolve() : reject(new Error(didTimeout ? "Staging database dump exceeded its bounded runtime." : `Staging database dump exited with code ${code}.`))));
    try { await Promise.all([pipeline(dumpProcess.stdout, hashCleartext, cipher, createWriteStream(partial, { mode: 0o600, flags: "wx" })), exited]); }
    finally { clearTimeout(timer); }
    await fs.rename(partial, archivePath);
    const archiveStats = await fs.stat(archivePath);
    const manifestBase = {
      schemaVersion: 1, environment: "staging", database: { name: identity.databaseName, postgresVersion: identity.postgresVersion }, databaseBytes: Number(identity.databaseBytes),
      backupId: archiveId, createdAt, bytes: archiveStats.size, sha256: encryptedDigest.digest("hex"),
      plaintextArchiveSha256: clearDigest.digest("hex"), encryption: { algorithm: "AES-256-GCM", ivBase64: iv.toString("base64"), authTagBase64: cipher.getAuthTag().toString("base64"), keyEnvelope },
      migrationLedger: migrationRows.map(row => ({ name: row.name, checksum: row.checksum })),
      releaseSourceSha: mode === "pre-migration" ? releaseRef : null,
      runnerRevision: env.RENDER_GIT_COMMIT || null, applicationRevision: env.HR_STAGING_APPLICATION_REVISION || null,
      releaseManifestSha256: env.HR_STAGING_APPLICATION_MANIFEST_SHA256 || null,
      r2RetentionEvidenceSha256: retention.sha256,
      r2RetentionEvidence: retention.evidence,
      uploadVerification: "pending", outcome: "pending",
    };
    client = new S3Client({ endpoint: env.BACKUP_OBJECT_STORAGE_ENDPOINT, region: env.BACKUP_OBJECT_STORAGE_REGION || "auto", forcePathStyle: true, credentials: { accessKeyId: env.BACKUP_OBJECT_STORAGE_ACCESS_KEY_ID, secretAccessKey: env.BACKUP_OBJECT_STORAGE_SECRET_ACCESS_KEY }, maxAttempts: 4 });
    const copies = [];
    const receipts = await Promise.all(scheduledClasses.map(async archiveClass => {
      const key = stagingArchiveObjectKey(archiveClass, createdAt, archiveFile);
      const receiptKey = stagingReceiptKey(createdAt, archiveId, archiveClass);
      return { archiveClass, key, receiptKey, receipt: await readJsonObject(client, target.bucket, receiptKey) };
    }));
    const completedCount = receipts.filter(item => item.receipt).length;
    if (completedCount > 0 && completedCount !== receipts.length) fail("This UTC backup run has only a partial set of completion receipts; preserving immutable evidence and requiring operator reconciliation.");
    for (const { archiveClass, key, receiptKey, receipt: priorReceipt } of receipts) {
      const expiresAt = stagingArchiveExpiresAt(createdAt, archiveClass);
      const lifecycleExpiresAt = stagingArchiveLifecycleExpiresAt(createdAt, archiveClass);
      const manifest = { ...manifestBase, archiveClass, retentionUntil: expiresAt, expiresAt: lifecycleExpiresAt, retentionPolicy: expiresAt ? "bucket-lock-and-lifecycle" : "pre-migration-release-recovery", storage: { provider: "cloudflare-r2", bucket: target.bucket, key }, uploadVerification: "pending", outcome: "pending" };
      const manifestKey = key.replace(/\.dump\.enc$/, ".manifest.json");
      const put = async (objectKey, body, contentType, metadata) => client.send(new PutObjectCommand({ Bucket: target.bucket, Key: objectKey, Body: body, ContentType: contentType, Metadata: metadata, ContentLength: typeof body === "string" ? Buffer.byteLength(body) : archiveStats.size, IfNoneMatch: "*" }), { abortSignal: AbortSignal.timeout(120_000) });
      const objectMetadata = { backupid: archiveId, sha256: manifestBase.sha256, archiveclass: archiveClass, keyreference: target.keyReference };
      if (priorReceipt) {
        if (priorReceipt.backupId !== archiveId || priorReceipt.archiveClass !== archiveClass || priorReceipt.outcome !== "success" || priorReceipt.verification !== "read-back-size-and-sha256-passed") fail(`Existing ${archiveClass} receipt is not a valid completed idempotent run.`);
        const priorManifest = await readJsonObject(client, target.bucket, manifestKey);
        if (!priorManifest || priorManifest.backupId !== archiveId || priorManifest.archiveClass !== archiveClass || priorManifest.sha256 !== priorReceipt.sha256 || priorManifest.bytes !== priorReceipt.bytes) fail(`Existing ${archiveClass} manifest does not match its receipt.`);
        if (!(await verifyStoredArchive(client, target.bucket, key, { backupId: archiveId, bytes: priorReceipt.bytes, sha256: priorReceipt.sha256 }))) fail(`Existing ${archiveClass} archive failed idempotent read-back integrity verification.`);
        copies.push({ archiveClass, key, manifestKey, receiptKey, expiresAt: priorReceipt.expiresAt, sha256: priorReceipt.sha256, bytes: priorReceipt.bytes, reusedVerifiedRun: true });
        continue;
      }
      try { await put(key, createReadStream(archivePath), "application/octet-stream", objectMetadata); }
      catch (error) {
        if (error?.$metadata?.httpStatusCode === 412 || error?.name === "PreconditionFailed") fail(`An incomplete or unreceipted ${archiveClass} object already exists for this UTC run; refusing to overwrite it.`);
        throw error;
      }
      const head = await client.send(new HeadObjectCommand({ Bucket: target.bucket, Key: key }), { abortSignal: AbortSignal.timeout(120_000) });
      if (head.ContentLength !== archiveStats.size || head.Metadata?.sha256 !== manifestBase.sha256 || head.Metadata?.backupid !== archiveId) fail(`Stored ${archiveClass} archive metadata did not match the generated artifact.`);
      if (lifecycleExpiresAt) {
        const expiryText = String(head.Expiration ?? "").match(/expiry-date="([^"]+)"/i)?.[1];
        const actualExpiry = Date.parse(expiryText ?? "");
        if (!Number.isFinite(actualExpiry) || actualExpiry < Date.parse(lifecycleExpiresAt)) fail(`Stored ${archiveClass} archive does not expose a sufficient enforced lifecycle expiry.`);
      }
      if (!(await verifyStoredArchive(client, target.bucket, key, { backupId: archiveId, bytes: archiveStats.size, sha256: manifestBase.sha256 }))) fail(`Stored ${archiveClass} archive failed independent read-back SHA-256 verification.`);
      manifest.uploadVerification = "read-back-size-and-sha256-passed";
      manifest.outcome = "success";
      const manifestBody = JSON.stringify(manifest, null, 2);
      try { await put(manifestKey, manifestBody, "application/json", { backupid: archiveId, sha256: sha256(manifestBody), archiveclass: archiveClass }); }
      catch (error) {
        if (error?.$metadata?.httpStatusCode === 412 || error?.name === "PreconditionFailed") fail(`An unreceipted ${archiveClass} manifest already exists; refusing to overwrite it.`);
        throw error;
      }
      const receipt = { schemaVersion: 1, environment: "staging", backupId: archiveId, archiveClass, createdAt, objectKey: key, manifestKey, sha256: manifestBase.sha256, bytes: archiveStats.size, retentionUntil: expiresAt, expiresAt: lifecycleExpiresAt, verification: manifest.uploadVerification, outcome: manifest.outcome };
      try { await put(receiptKey, JSON.stringify(receipt), "application/json", { backupid: archiveId, archiveclass: archiveClass, outcome: "success" }); }
      catch (error) {
        if (error?.$metadata?.httpStatusCode === 412 || error?.name === "PreconditionFailed") fail(`A concurrent ${archiveClass} receipt was written; retry will verify it before reporting success.`);
        throw error;
      }
      copies.push({ archiveClass, key, manifestKey, receiptKey, retentionUntil: expiresAt, expiresAt: lifecycleExpiresAt, sha256: manifestBase.sha256, bytes: archiveStats.size });
    }
    console.info(JSON.stringify({ status: "PASS", environment: "staging", backupId: archiveId, database: identity.databaseName, postgresVersion: identity.postgresVersion, copies }));
    return { backupId: archiveId, copies };
  } catch (error) {
    const message = error instanceof Error ? error.message.replace(String(env.DATABASE_URL ?? ""), "[database hidden]").replace(dbUrl.password, "[password hidden]") : "Unknown Staging backup error.";
    console.error(`BLOCKED Staging backup/restore job failed: ${message}`);
    throw error;
  } finally {
    dumpProcess?.kill("SIGKILL");
    await prisma.$disconnect().catch(() => undefined);
    client?.destroy();
    dataKey.fill(0);
    if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { await executeStagingDatabaseArchive(); }
  catch {
    process.exitCode = 1;
    await recordArchiveFailure(process.env).catch(() => console.error("Staging backup failure marker unavailable."));
  }
}

// Best effort, never change the outcome of the Cron or write to the receipt prefix.
export async function recordArchiveFailure(env, now = new Date(), clientFactory = options => new S3Client(options)) {
  if (env.APP_ENV !== "staging" || (env.STAGING_BACKUP_MODE || "scheduled") !== "scheduled" ||
      env.BACKUP_EXECUTION_CONFIRM !== "staging-scheduled-backup" ||
      env.BACKUP_OBJECT_STORAGE_BUCKET !== "zentric-staging-db-backups" ||
      env.BACKUP_OBJECT_STORAGE_ENDPOINT !== "https://681d300eefd55d60551307f240378dcb.r2.cloudflarestorage.com" ||
      !env.BACKUP_OBJECT_STORAGE_ACCESS_KEY_ID || !env.BACKUP_OBJECT_STORAGE_SECRET_ACCESS_KEY) return;
  const client = clientFactory({ endpoint: env.BACKUP_OBJECT_STORAGE_ENDPOINT, region: "auto", forcePathStyle: true,
    credentials: { accessKeyId: env.BACKUP_OBJECT_STORAGE_ACCESS_KEY_ID, secretAccessKey: env.BACKUP_OBJECT_STORAGE_SECRET_ACCESS_KEY }, maxAttempts: 2 });
  const failedAt = now.toISOString();
  try {
    await client.send(new PutObjectCommand({ Bucket: env.BACKUP_OBJECT_STORAGE_BUCKET,
      Key: "database-archives/staging/monitor-state/archive-failures/" + failedAt + ".json",
      Body: JSON.stringify({ failedAt }), ContentType: "application/json", IfNoneMatch: "*" }),
    { abortSignal: AbortSignal.timeout(15000) });
  } finally { client.destroy(); }
}
