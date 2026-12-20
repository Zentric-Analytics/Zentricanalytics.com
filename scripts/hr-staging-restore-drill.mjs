import crypto from "node:crypto";
import fs from "node:fs/promises";
import { createWriteStream, createReadStream } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { PrismaClient } from "@prisma/client";

const sha = value => crypto.createHash("sha256").update(value).digest("hex");

export function isQuarterlyRestoreDate(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.getUTCDate() === 1 && [0, 3, 6, 9].includes(date.getUTCMonth());
}

export function isAnnualDisasterRecoveryDate(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.getUTCDate() === 1 && date.getUTCMonth() === 0;
}

function run(command, args, { env = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: process.env.LANG || "C" }, capture = false, timeoutMs = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: capture ? ["ignore", "pipe", "ignore"] : ["ignore", "ignore", "ignore"], windowsHide: true });
    let stdout = "";
    let timedOut = false;
    if (capture) child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGTERM"); setTimeout(() => child.kill("SIGKILL"), 5_000).unref(); }, timeoutMs);
    child.once("error", () => { clearTimeout(timer); reject(new Error("Isolated restore command could not start.")); });
    child.once("close", code => {
      clearTimeout(timer);
      if (code === 0 && !timedOut) resolve(stdout);
      else reject(new Error(timedOut ? "Isolated restore command exceeded its bounded runtime." : "Isolated restore command failed."));
    });
  });
}

async function readEvidence(client, bucket, key) {
  try {
    const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: AbortSignal.timeout(60_000) });
    const chunks = [];
    for await (const chunk of object.Body) chunks.push(Buffer.from(chunk));
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (error) {
    if (error?.$metadata?.httpStatusCode === 404 || error?.name === "NoSuchKey" || error?.name === "NotFound") return null;
    throw error;
  }
}

export function restoreRunKind(now, backupId, env) {
  if (env.DATABASE_URL || env.DIRECT_URL || env.MIGRATION_DATABASE_URL) throw new Error("Live database connections are forbidden in the isolated restore job.");
  if (isQuarterlyRestoreDate(now)) return "quarterly";
  const expected = "staging-" + now.toISOString().slice(0, 10).replaceAll("-", "");
  if (env.STAGING_INITIAL_RESTORE_BACKUP_ID !== expected || backupId !== expected) {
    throw new Error("An off-schedule restore requires an explicit match to today's UTC Staging daily archive.");
  }
  return "initial";
}

export async function runStagingRestoreDrill({ client, bucket, objectKey, manifest, env = process.env, now = new Date() }) {
  const runKind = restoreRunKind(now, manifest.backupId, env);
  if (env.APP_ENV !== "staging" || env.STAGING_RESTORE_CONFIRM !== "isolated-local-postgres18" || !env.BACKUP_KEY_ENCRYPTION_PRIVATE_KEY_PEM) {
    throw new Error("Quarterly isolated Staging restore prerequisites are unavailable.");
  }
  if (!env.BACKUP_KEY_REFERENCE || manifest.encryption?.keyEnvelope?.keyReference !== env.BACKUP_KEY_REFERENCE) throw new Error("Quarterly restore key reference does not match the versioned archive key envelope.");
  const startedAt = Date.now();
  const evidenceKey = `database-archives/staging/restore-evidence/${new Date(now).toISOString().slice(0, 10)}/${manifest.backupId}.json`;
  const previousEvidence = await readEvidence(client, bucket, evidenceKey);
  if (previousEvidence) {
    if (previousEvidence.outcome !== "success" || previousEvidence.backupId !== manifest.backupId || previousEvidence.archiveSha256 !== manifest.sha256) throw new Error("Existing quarterly restore evidence does not match the protected archive.");
    return { evidenceKey, durationMs: previousEvidence.durationMs, backupId: manifest.backupId, reusedVerifiedRun: true };
  }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zentric-staging-restore-"));
  const encryptedPath = path.join(root, "backup.dump.enc");
  const clearPath = path.join(root, "backup.dump");
  const dataDirectory = path.join(root, "pgdata");
  const pgBin = env.PG18_BINDIR || "/usr/lib/postgresql/18/bin";
  const pgUser = env.PG18_OS_USER || "postgres";
  const port = Number(env.STAGING_RESTORE_LOCAL_PORT || "55432");
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Isolated restore port is invalid.");
  let databaseStarted = false;
  try {
    const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: objectKey }), { abortSignal: AbortSignal.timeout(180_000) });
    const cipherDigest = crypto.createHash("sha256");
    let cipherBytes = 0;
    const measureCipher = new Transform({ transform(chunk, _encoding, callback) { cipherBytes += chunk.length; cipherDigest.update(chunk); callback(null, chunk); } });
    await pipeline(object.Body, measureCipher, createWriteStream(encryptedPath, { mode: 0o600, flags: "wx" }));
    if (cipherBytes !== manifest.bytes || cipherDigest.digest("hex") !== manifest.sha256) throw new Error("Protected backup retrieval failed archive integrity verification.");
    const requiredBytes = Number(manifest.databaseBytes) * 1.25 + Number(manifest.bytes) * 2 + 512 * 1024 * 1024;
    const availableBytes = Number((await fs.statfs(root)).bavail) * Number((await fs.statfs(root)).bsize);
    if (!Number.isSafeInteger(Number(manifest.databaseBytes)) || !Number.isFinite(requiredBytes) || availableBytes < requiredBytes) throw new Error("Isolated restore container has insufficient safe temporary capacity.");

    const privateKey = crypto.createPrivateKey({ key: env.BACKUP_KEY_ENCRYPTION_PRIVATE_KEY_PEM, passphrase: env.BACKUP_KEY_ENCRYPTION_PRIVATE_KEY_PASSPHRASE || undefined });
    const dek = crypto.privateDecrypt({ key: privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, Buffer.from(manifest.encryption.keyEnvelope.wrappedKeyBase64, "base64"));
    if (dek.length !== 32) throw new Error("Protected backup key envelope is invalid.");
    const decipher = crypto.createDecipheriv("aes-256-gcm", dek, Buffer.from(manifest.encryption.ivBase64, "base64"));
    decipher.setAuthTag(Buffer.from(manifest.encryption.authTagBase64, "base64"));
    const clearDigest = crypto.createHash("sha256");
    const measureClear = new Transform({ transform(chunk, _encoding, callback) { clearDigest.update(chunk); callback(null, chunk); } });
    try {
      await pipeline(createReadStream(encryptedPath), decipher, measureClear, createWriteStream(clearPath, { mode: 0o600, flags: "wx" }));
      if (clearDigest.digest("hex") !== manifest.plaintextArchiveSha256) throw new Error("Decrypted protected backup failed plaintext archive integrity verification.");
    } finally { dek.fill(0); }

    await run("chown", ["-R", `${pgUser}:${pgUser}`, root]);
    await run("runuser", ["-u", pgUser, "--", path.join(pgBin, "initdb"), "-D", dataDirectory, "--auth-local=trust", "--auth-host=trust", "--username=restore"]);
    await run("runuser", ["-u", pgUser, "--", path.join(pgBin, "pg_ctl"), "-D", dataDirectory, "-o", `-h 127.0.0.1 -p ${port}`, "-w", "start"]);
    databaseStarted = true;
    await run(path.join(pgBin, "createdb"), ["-h", "127.0.0.1", "-p", String(port), "-U", "restore", "zentric_restore_drill"]);
    await run(path.join(pgBin, "pg_restore"), ["--exit-on-error", "--no-owner", "--no-privileges", "--host", "127.0.0.1", "--port", String(port), "--username", "restore", "--dbname", "zentric_restore_drill", clearPath], { timeoutMs: 3_600_000 });
    const databaseUrl = `postgresql://restore@127.0.0.1:${port}/zentric_restore_drill`;
    const restoredDb = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    try {
      const [identityRows, ledgerRows] = await Promise.all([
        restoredDb.$queryRaw`SELECT current_database() AS name, current_setting('server_version') AS version`,
        restoredDb.$queryRaw`SELECT migration_name AS name, checksum FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`,
      ]);
      const actual = ledgerRows.map(row => [row.name, row.checksum]);
      const expected = manifest.migrationLedger.map(row => [row.name, row.checksum]);
      if (identityRows[0]?.name !== "zentric_restore_drill" || identityRows[0]?.version.split(".")[0] !== "18" || JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error("Isolated restoration migration ledger or PostgreSQL version does not match the protected manifest.");
    } finally { await restoredDb.$disconnect(); }
    await run(process.execPath, ["scripts/hr-restore-drill.mjs"], { env: { APP_ENV: "staging", DATABASE_URL: databaseUrl, DR_RESTORE_EXPECTED_DATABASE_URL: databaseUrl, DR_RESTORE_SOURCE_DATABASE_URL: "postgresql://source@dpg-staging.internal:5432/zentric_analytics_staging", DR_RESTORE_CONFIRM: "isolated-restore", APPLICATION_BASE_URL: "https://restore.zentricanalytics.invalid", PATH: process.env.PATH, HOME: process.env.HOME } });
    const evidence = {
      schemaVersion: 1,
      environment: "staging",
      backupId: manifest.backupId,
      objectKey,
      archiveSha256: manifest.sha256,
      databaseBytes: manifest.databaseBytes,
      runKind,
      verifiedAt: new Date().toISOString(),
      encryptedObjectReadBack: "passed",
      ciphertextSha256: manifest.sha256,
      decryptionAndAuthentication: "passed",
      plaintextArchiveSha256: manifest.plaintextArchiveSha256,
      isolatedPostgresVersion: "18",
      restoreVerification: "passed",
      annualDisasterRecoveryExercise: isAnnualDisasterRecoveryDate(now) ? "passed" : null,
      durationMs: Date.now() - startedAt,
      outcome: "success",
    };
    const body = JSON.stringify(evidence, null, 2);
    try {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: evidenceKey, Body: body, ContentType: "application/json", ContentLength: Buffer.byteLength(body), IfNoneMatch: "*", Metadata: { backupid: manifest.backupId, outcome: "success", sha256: sha(body) } }), { abortSignal: AbortSignal.timeout(120_000) });
    } catch (error) {
      if (!(error?.$metadata?.httpStatusCode === 412 || error?.name === "PreconditionFailed")) throw error;
      const concurrentEvidence = await readEvidence(client, bucket, evidenceKey);
      if (!concurrentEvidence || concurrentEvidence.outcome !== "success" || concurrentEvidence.backupId !== manifest.backupId || concurrentEvidence.archiveSha256 !== manifest.sha256) throw new Error("Concurrent restore evidence did not match the verified protected archive.");
    }
    return { evidenceKey, durationMs: evidence.durationMs, backupId: manifest.backupId };
  } finally {
    if (databaseStarted) await run("runuser", ["-u", pgUser, "--", path.join(pgBin, "pg_ctl"), "-D", dataDirectory, "-m", "immediate", "-w", "stop"]).catch(() => undefined);
    await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
}
