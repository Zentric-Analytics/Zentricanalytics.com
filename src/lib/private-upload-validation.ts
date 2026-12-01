import path from 'node:path';
import { detectDocumentContentType, validateHrDocumentFile } from './hr/documents/validation';
import { assertDocxContainer } from './docx-admission';

const formats: Record<string, { type: string; aliases: string[] }> = {
  pdf: { type: 'application/pdf', aliases: [] },
  jpg: { type: 'image/jpeg', aliases: ['image/pjpeg', 'image/jpg'] },
  jpeg: { type: 'image/jpeg', aliases: ['image/pjpeg', 'image/jpg'] },
  png: { type: 'image/png', aliases: ['image/x-png'] },
  webp: { type: 'image/webp', aliases: [] },
  doc: { type: 'application/msword', aliases: [] },
  docx: { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', aliases: [] },
};
const generic = new Set(['', 'application/octet-stream', 'binary/octet-stream']);
export class PrivateUploadContentError extends Error {
  constructor(message = 'File content does not match its filename or document type.') {
    super(message);
    this.name = 'PrivateUploadContentError';
  }
}
const mismatch = () => new PrivateUploadContentError();

/** Admission checks only: bounded DOCX structure/signatures do not replace malware scanning. */
export function assertPrivateUploadContent(file: Pick<File, 'name' | 'type' | 'size'>, bytes: Uint8Array, maxBytes: number) {
  const extension = path.extname(file.name).slice(1).toLowerCase();
  const format = formats[extension];
  if (!format || !bytes.byteLength || file.size !== bytes.byteLength || !Number.isSafeInteger(maxBytes) || maxBytes <= 0 || bytes.byteLength > maxBytes) throw mismatch();
  if (!generic.has(file.type) && file.type !== format.type && !format.aliases.includes(file.type)) throw mismatch();
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (['pdf', 'jpg', 'jpeg', 'png'].includes(extension)) {
    if (detectDocumentContentType(bytes) !== format.type) throw mismatch();
    try { validateHrDocumentFile({ name: file.name, size: file.size, type: format.type }, bytes, maxBytes); }
    catch (error) { throw new PrivateUploadContentError(error instanceof Error ? error.message : undefined); }
    return;
  }
  if (extension === 'doc') {
    if (buffer.length < 512 || !buffer.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) throw mismatch();
    return;
  }
  if (extension === 'docx') {
    try { assertDocxContainer(buffer); }
    catch { throw new PrivateUploadContentError('The DOCX container is invalid or exceeds safe structural limits.'); }
    return;
  }
  if (buffer.length < 20 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WEBP' || buffer.readUInt32LE(4) + 8 !== buffer.length) throw mismatch();
}
