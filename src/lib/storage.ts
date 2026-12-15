import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  hrObjectStorage,
  hrStorageProvider,
  PrivateObjectNotFoundError,
  PrivateObjectStorageError,
  type PrivateObjectLocation,
  s3CompatibleStorageConfigured,
  validateStorageKey,
  verifyQuarantineUpload,
} from "./hr/storage";
import { randomToken } from "./security";
import { assertPrivateUploadContent } from "./private-upload-validation";

export const DEFAULT_UPLOAD_MAX_BYTES = 20_971_520;
const configuredUploadMaxBytes = Number(process.env.UPLOAD_MAX_BYTES);
export const MAX_CV_BYTES =
  Number.isFinite(configuredUploadMaxBytes) && configuredUploadMaxBytes > 0
    ? configuredUploadMaxBytes
    : DEFAULT_UPLOAD_MAX_BYTES;
export const ALLOWED_CV_MIME_TYPES = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "image/jpeg",
  "image/pjpeg",
  "image/jpg",
  "image/png",
  "image/x-png",
  "image/webp",
]);
export const ALLOWED_CV_EXTENSIONS = new Set([
  "pdf",
  "doc",
  "docx",
  "jpg",
  "jpeg",
  "png",
  "webp",
]);
const GENERIC_UPLOAD_MIME_TYPES = new Set([
  "",
  "application/octet-stream",
  "binary/octet-stream",
]);
export const LOCAL_PRIVATE_PROVIDER = "local-private";
export const S3_COMPATIBLE_PROVIDER = "s3-compatible";
export class PrivateUploadStorageConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PrivateUploadStorageConfigurationError";
  }
}

function fileExtension(name: string) {
  return name.split(".").pop()?.toLowerCase() ?? "";
}

export function validateCvFile(file: File | null | undefined) {
  if (!file || file.size === 0)
    return "Upload your CV/resume or supporting document.";
  if (file.size > MAX_CV_BYTES) return "Upload a file that is 20MB or smaller.";
  const extension = fileExtension(file.name);
  const extensionAllowed = ALLOWED_CV_EXTENSIONS.has(extension);
  const mimeAllowed = ALLOWED_CV_MIME_TYPES.has(file.type);
  const safeFallbackMime = GENERIC_UPLOAD_MIME_TYPES.has(file.type);
  if (mimeAllowed && extensionAllowed) return null;
  if (safeFallbackMime && extensionAllowed) return null;
  return "Upload a PDF, DOC, DOCX, JPG, JPEG, PNG, or WEBP file.";
}

export function validateOnboardingDocumentFile(file: File | null | undefined) {
  if (!file || file.size === 0) return null;
  return validateCvFile(file);
}

export function selectedStorageProvider() {
  return (
    process.env.PRIVATE_OBJECT_STORAGE_PROVIDER ||
    process.env.OBJECT_STORAGE_PROVIDER ||
    LOCAL_PRIVATE_PROVIDER
  ).trim().toLowerCase();
}

function assertLocalPrivateProvider(provider: string, operation: string) {
  if (provider !== LOCAL_PRIVATE_PROVIDER)
    throw new Error(
      `${provider} storage is configured but no private ${operation} adapter is enabled in this build.`,
    );
}

function sanitizeStorageSegment(value: string) {
  const sanitized = value
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/\.{2,}/g, "_")
    .replace(/^\.+$/, "_");
  return sanitized || "upload";
}

function isProductionLikeRuntime() {
  return (
    process.env.NODE_ENV === "production" ||
    process.env.VERCEL_ENV === "production" ||
    process.env.VERCEL_ENV === "preview" ||
    process.env.APP_ENV === "production" ||
    process.env.APP_ENV === "staging"
  );
}

export function privateUploadRoot() {
  return path.resolve(
    process.env.PRIVATE_UPLOAD_ROOT ??
      path.join(process.cwd(), ".private-uploads"),
  );
}

export function assertPrivateUploadStorageConfigured() {
  const provider = selectedStorageProvider();
  if ([S3_COMPATIBLE_PROVIDER, "aws-s3"].includes(provider)) {
    if (provider !== hrStorageProvider() || !s3CompatibleStorageConfigured()) {
      throw new PrivateUploadStorageConfigurationError(
        "S3-compatible private upload storage configuration is incomplete.",
      );
    }
    if (isProductionLikeRuntime() && (provider !== "aws-s3" || process.env.MALWARE_SCANNER_PROVIDER !== "aws-guardduty-s3" || !/^\d{12}$/.test(process.env.AWS_ACCOUNT_ID ?? ""))) throw new PrivateUploadStorageConfigurationError("Managed applicant scanning configuration is incomplete.");
    return;
  }
  assertLocalPrivateProvider(provider, "object storage");
  if (
    provider === LOCAL_PRIVATE_PROVIDER &&
    isProductionLikeRuntime()
  ) {
    throw new PrivateUploadStorageConfigurationError(
      "Production/staging applicant uploads require versioned AWS S3 and managed malware scanning.",
    );
  }
}

export async function ensurePrivateUploadStorageWritable() {
  assertPrivateUploadStorageConfigured();
  const provider = selectedStorageProvider();
  if ([S3_COMPATIBLE_PROVIDER, "aws-s3"].includes(provider)) return;
  assertLocalPrivateProvider(provider, "write");
  const root = privateUploadRoot();
  try {
    await mkdir(root, { recursive: true });
    await access(root, constants.R_OK | constants.W_OK);
    const metadata = await stat(root);
    if (!metadata.isDirectory()) {
      throw new PrivateUploadStorageConfigurationError(
        "PRIVATE_UPLOAD_ROOT must point to a writable private directory.",
      );
    }
  } catch (error) {
    if (error instanceof PrivateUploadStorageConfigurationError) throw error;
    throw new PrivateUploadStorageConfigurationError(
      `PRIVATE_UPLOAD_ROOT is not writable by the app: ${root}`,
    );
  }
}

export function resolvePrivateUploadPath(storageKey: string) {
  if (!storageKey || path.isAbsolute(storageKey))
    throw new Error("Invalid private upload key.");
  const root = privateUploadRoot();
  const resolved = path.resolve(root, storageKey);
  const relative = path.relative(root, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative))
    throw new Error("Invalid private upload key.");
  return resolved;
}

export async function savePrivateUpload(file: File, applicationId: string) {
  const invalid = validateCvFile(file);
  if (invalid) throw new Error(invalid);
  const bytes = new Uint8Array(await file.arrayBuffer());
  assertPrivateUploadContent({ name: file.name, type: file.type, size: file.size }, bytes, MAX_CV_BYTES);
  const provider = selectedStorageProvider();
  await ensurePrivateUploadStorageWritable();
  const safeApplicationId = sanitizeStorageSegment(applicationId);
  const safeName = sanitizeStorageSegment(file.name);
  const key = path.posix.join("quarantine", "applicants", safeApplicationId, `${randomToken(24)}-${safeName}`);
  const checksum = createHash("sha256").update(bytes).digest("hex");
  if ([S3_COMPATIBLE_PROVIDER, "aws-s3"].includes(provider)) {
    validateStorageKey(key);
    const storage = hrObjectStorage();
    const location = await storage.quarantineUpload(key, bytes, file.type || "application/octet-stream", checksum);
    try {
      if (provider === "aws-s3" && (!location.versionId || location.versionId === "null" || !location.eTag || !location.bucket)) throw new Error("Immutable applicant object version is required.");
      await verifyQuarantineUpload(storage, location, bytes.length, checksum);
    } catch (error) {
      if (location.versionId && location.versionId !== "null") await storage.deleteVersion(location).catch(() => undefined);
      throw error;
    }
    return { storageKey: key, provider, restricted: true, storageBucket: location.bucket ?? null, storageVersionId: location.versionId ?? null, storageEtag: location.eTag ?? null, checksum, scanStatus: "PENDING" as const };
  }
  const fullPath = resolvePrivateUploadPath(key);
  await mkdir(path.dirname(fullPath), { recursive: true });
  await writeFile(fullPath, bytes, { flag: "wx" });
  const verified = await privateUploadExists(key, provider);
  const metadata = verified ? await stat(fullPath) : null;
  console.info("privateUploadSaveDiagnostic", {
    applicationId,
    provider,
    storageKeyPresent: Boolean(key),
    privateUploadRootConfigured: Boolean(process.env.PRIVATE_UPLOAD_ROOT),
    fileExistsAfterSave: verified,
    diskSizeBytes: metadata?.size ?? null,
    databaseMetadataSizeBytes: file.size,
  });
  if (!verified || metadata?.size !== bytes.length) {
    await rm(fullPath, { force: true });
    throw new Error("Private upload write verification failed.");
  }
  return {
    storageKey: key,
    provider: LOCAL_PRIVATE_PROVIDER,
    restricted: true,
    storageBucket: null, storageVersionId: null, storageEtag: null, checksum, scanStatus: "PENDING" as const,
  };
}

export async function deletePrivateUpload(
  storageKey: string,
  provider = LOCAL_PRIVATE_PROVIDER,
  upload?: ApplicantUploadCustody,
) {
  if ([S3_COMPATIBLE_PROVIDER, "aws-s3"].includes(provider)) {
    if (!upload) throw new Error("Immutable upload custody required for cleanup.");
    await hrObjectStorage().deleteVersion(applicantObjectLocation({ ...upload, provider, storageKey }));
    return;
  }
  assertLocalPrivateProvider(provider, "delete");
  await rm(resolvePrivateUploadPath(storageKey), { force: true });
}

export async function readPrivateUpload(
  storageKey: string,
  provider = LOCAL_PRIVATE_PROVIDER,
  custody?: ApplicantUploadCustody,
) {
  if (!custody || custody.scanStatus !== "CLEAN" || !custody.releasedAt || !custody.scanCompletedAt || custody.scanProvider !== "aws-guardduty-s3" || !custody.providerScanEventId || custody.providerScanStatus !== "NO_THREATS_FOUND" || provider !== "aws-s3" || provider !== hrStorageProvider()) throw new ApplicantDocumentBlockedError();
  const location = applicantObjectLocation({ ...custody, provider, storageKey });
  const storage = hrObjectStorage();
  const metadata = await storage.headVersion(location);
  if (metadata.scanStatus !== "NO_THREATS_FOUND" || metadata.versionId !== location.versionId || metadata.eTag !== location.eTag || metadata.checksum !== location.checksum) throw new ApplicantDocumentBlockedError();
  const buffer = await storage.getAuthorized(location);
  if (buffer.length !== metadata.sizeBytes || createHash("sha256").update(buffer).digest("hex") !== location.checksum) throw new ApplicantDocumentBlockedError();
  return { buffer, metadata, sizeBytes: buffer.length };
}

export type ApplicantUploadCustody = {
  storageBucket?: string | null; storageVersionId?: string | null; storageEtag?: string | null;
  checksum?: string | null; scanStatus?: string; scanCompletedAt?: Date | null;
  scanProvider?: string | null; providerScanEventId?: string | null; providerScanStatus?: string | null; releasedAt?: Date | null;
};
export function applicantObjectLocation(upload: ApplicantUploadCustody & { provider: string; storageKey: string }): PrivateObjectLocation {
  if (!upload.checksum || !/^[a-f0-9]{64}$/.test(upload.checksum)) throw new ApplicantDocumentBlockedError();
  if (upload.provider === "aws-s3" && (!upload.storageBucket || !upload.storageVersionId || upload.storageVersionId === "null" || !upload.storageEtag)) throw new ApplicantDocumentBlockedError();
  return { provider: upload.provider, key: validateStorageKey(upload.storageKey), bucket: upload.storageBucket ?? undefined, versionId: upload.storageVersionId ?? undefined, eTag: upload.storageEtag ?? undefined, checksum: upload.checksum };
}

/** Checks the exact immutable applicant file version and custody metadata without downloading its contents. */
export async function privateUploadVersionDiagnostic(storageKey: string, provider: string, custody: ApplicantUploadCustody, expectedSizeBytes?: number) {
  if (provider !== "aws-s3" || provider !== hrStorageProvider() || custody.scanStatus !== "CLEAN" ||
      custody.scanProvider !== "aws-guardduty-s3" || custody.providerScanStatus !== "NO_THREATS_FOUND" ||
      !custody.releasedAt || !custody.scanCompletedAt) return { fileExists: false };
  let location: PrivateObjectLocation;
  try {
    location = applicantObjectLocation({ ...custody, provider, storageKey });
  } catch (error) {
    if (error instanceof ApplicantDocumentBlockedError) return { fileExists: false };
    throw error;
  }
  try {
    const metadata = await hrObjectStorage().headVersion(location);
    return { fileExists: metadata.versionId === location.versionId && metadata.eTag === location.eTag &&
      metadata.checksum === location.checksum && metadata.scanStatus === "NO_THREATS_FOUND" &&
      (expectedSizeBytes === undefined || metadata.sizeBytes === expectedSizeBytes) };
  } catch (error) {
    if (error instanceof PrivateObjectNotFoundError || (error && typeof error === "object" && "code" in error && error.code === "ENOENT")) {
      return { fileExists: false };
    }
    if (error instanceof PrivateObjectStorageError) throw error;
    throw error;
  }
}
export class ApplicantDocumentBlockedError extends Error {
  constructor() { super("Applicant document is quarantined or scan verification is unavailable."); this.name = "ApplicantDocumentBlockedError"; }
}
export function applicantUploadMetadata(upload: Awaited<ReturnType<typeof savePrivateUpload>>) {
  return { storageKey: upload.storageKey, provider: upload.provider, restricted: true, storageBucket: upload.storageBucket, storageVersionId: upload.storageVersionId, storageEtag: upload.storageEtag, checksum: upload.checksum, scanStatus: upload.scanStatus };
}

export function sanitizeDownloadFilename(name: string) {
  const sanitized = name
    .replace(/[/\r\n\0]/g, "_")
    .replace(/[^a-zA-Z0-9._ -]/g, "_")
    .trim();
  return sanitized || "document";
}

export async function privateUploadExists(
  storageKey: string,
  provider = LOCAL_PRIVATE_PROVIDER,
) {
  if ([S3_COMPATIBLE_PROVIDER, "aws-s3"].includes(provider)) {
    return hrObjectStorage().exists(storageKey);
  }
  if (provider !== LOCAL_PRIVATE_PROVIDER) return false;
  try {
    await access(resolvePrivateUploadPath(storageKey), constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

async function pathExists(target: string) {
  try {
    await access(target, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function pathWritable(target: string) {
  try {
    await access(target, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export async function privateUploadDiagnostic(
  storageKey?: string | null,
  provider = selectedStorageProvider(),
) {
  const root = privateUploadRoot();
  const rootExists = await pathExists(root);
  const rootWritable = rootExists ? await pathWritable(root) : false;
  const rootConfigured = Boolean(process.env.PRIVATE_UPLOAD_ROOT);
  const storageKeyPresent = Boolean(storageKey);
  const localPrivateStorageAvailable = provider === LOCAL_PRIVATE_PROVIDER;
  let expectedResolvedFilePath: string | null = null;
  let fileExists = false;
  let fileSizeOnDisk: number | null = null;
  if (storageKeyPresent && localPrivateStorageAvailable) {
    try {
      expectedResolvedFilePath = resolvePrivateUploadPath(storageKey!);
      const metadata = await stat(expectedResolvedFilePath);
      fileExists = metadata.isFile();
      fileSizeOnDisk = fileExists ? metadata.size : null;
    } catch {
      fileExists = false;
    }
  }
  if (storageKeyPresent && [S3_COMPATIBLE_PROVIDER, "aws-s3"].includes(provider)) {
    try {
      const metadata = await hrObjectStorage().head(storageKey!);
      fileExists = true;
      fileSizeOnDisk = metadata.sizeBytes;
    } catch {
      fileExists = false;
    }
  }
  return {
    provider,
    storageKeyPresent,
    privateUploadRootConfigured: rootConfigured,
    resolvedPrivateUploadRoot: root,
    localPrivateStorageAvailable,
    fileExists,
    rootExists,
    rootWritable,
    expectedResolvedFilePath,
    fileSizeOnDisk,
  };
}

export async function privateUploadConfigurationStatus() {
  const rootConfigured = Boolean(process.env.PRIVATE_UPLOAD_ROOT);
  const root = privateUploadRoot();
  const rootExists = await pathExists(root);
  const rootWritable = rootExists ? await pathWritable(root) : false;
  return {
    provider: selectedStorageProvider(),
    appEnv: process.env.APP_ENV ?? null,
    nodeEnv: process.env.NODE_ENV ?? null,
    rootConfigured,
    resolvedPrivateUploadRoot: root,
    rootExists,
    rootWritable,
    localPrivateStorageAvailable:
      selectedStorageProvider() === LOCAL_PRIVATE_PROVIDER,
    localPrivateUsesDefaultEphemeralPath: !rootConfigured,
  };
}

export const ALLOWED_ID_DOCUMENT_MIME_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/pjpeg",
  "image/jpg",
  "image/png",
  "image/x-png",
  "image/webp",
]);
export const ALLOWED_ID_DOCUMENT_EXTENSIONS = new Set([
  "pdf",
  "jpg",
  "jpeg",
  "png",
  "webp",
]);

export function validateIdentityDocumentFile(
  file: File | null | undefined,
  requiredMessage: string,
) {
  if (!file || file.size === 0) return requiredMessage;
  if (file.size > MAX_CV_BYTES) return "Upload a file that is 20MB or smaller.";
  const extension = fileExtension(file.name);
  const extensionAllowed = ALLOWED_ID_DOCUMENT_EXTENSIONS.has(extension);
  const mimeAllowed = ALLOWED_ID_DOCUMENT_MIME_TYPES.has(file.type);
  const safeFallbackMime = GENERIC_UPLOAD_MIME_TYPES.has(file.type);
  if ((mimeAllowed || safeFallbackMime) && extensionAllowed) return null;
  return "Upload a PDF, JPG, JPEG, PNG, or WEBP file.";
}
