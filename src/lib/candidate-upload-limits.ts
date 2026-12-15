// Reserve 1 MiB for multipart headers and non-file fields below Next's 25 MiB limit.
export const CANDIDATE_TOTAL_UPLOAD_BYTES = 24 * 1024 * 1024;
export const CANDIDATE_UPLOAD_MESSAGE = 'Keep the combined size of your uploads at 24 MB or less. Choose smaller files and try again.';

export function candidateUploadsTooLarge(form: FormData) {
  let total = 0;
  for (const value of form.values()) {
    if (typeof value !== 'string') total += value.size;
  }
  return total > CANDIDATE_TOTAL_UPLOAD_BYTES;
}

export const DEFAULT_UPLOAD_MAX_BYTES = 20_971_520;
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

// Browser and server share metadata checks. Byte-level validation stays in private storage.
export function candidateFileError(file: File, identity: boolean, maxBytes = DEFAULT_UPLOAD_MAX_BYTES) {
  if (!file.size) return 'Choose a file that is not empty.';
  if (file.size > maxBytes) return 'Upload a file that is 20MB or smaller.';
  const extensions = identity ? ALLOWED_ID_DOCUMENT_EXTENSIONS : ALLOWED_CV_EXTENSIONS;
  const types = identity ? ALLOWED_ID_DOCUMENT_MIME_TYPES : ALLOWED_CV_MIME_TYPES;
  if (extensions.has(file.name.split('.').pop()?.toLowerCase() ?? '') &&
      (types.has(file.type) || GENERIC_UPLOAD_MIME_TYPES.has(file.type))) return null;
  return identity ? 'Upload a PDF, JPG, JPEG, PNG, or WEBP file.' : 'Upload a PDF, DOC, DOCX, JPG, JPEG, PNG, or WEBP file.';
}
