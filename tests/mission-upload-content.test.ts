import { mkdtemp, access, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertPrivateUploadContent } from '../src/lib/private-upload-validation';
import { savePrivateUpload } from '../src/lib/storage';
import docxFixtures from './fixtures/remediation-docx.json';

const pdf = Buffer.from('%PDF-1.4\nstartxref\n0\n%%EOF\n');
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0xff, 0xd9]);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from([0, 0, 0, 0]), Buffer.from('IEND'), Buffer.alloc(4)]);
const doc = Buffer.alloc(512); Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(doc);
const docx = Buffer.from(docxFixtures.fixtures.deflated.base64, 'base64');
const webp = Buffer.alloc(20); webp.write('RIFF'); webp.writeUInt32LE(12, 4); webp.write('WEBP', 8); webp.write('VP8 ', 12);
const max = 20 * 1024 * 1024;
afterEach(() => vi.unstubAllEnvs());

describe('public private-upload admission', () => {
  it.each([
    ['pdf', 'application/pdf', pdf], ['jpg', 'image/jpeg', jpeg], ['jpeg', 'image/pjpeg', jpeg],
    ['png', 'image/x-png', png], ['doc', 'application/msword', doc],
    ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', docx], ['webp', 'image/webp', webp],
  ] as const)('retains %s admission and generic browser MIME fallback', (extension, type, bytes) => {
    expect(() => assertPrivateUploadContent({ name: `synthetic.${extension}`, type, size: bytes.length }, bytes, max)).not.toThrow();
    expect(() => assertPrivateUploadContent({ name: `synthetic.${extension}`, type: 'application/octet-stream', size: bytes.length }, bytes, max)).not.toThrow();
  });
  it.each([
    ['fake.pdf', 'application/pdf', Buffer.from('<html>unsafe rename</html>')],
    ['fake.png', 'application/pdf', pdf], ['fake.pdf', 'image/png', pdf],
    ['truncated.pdf', 'application/pdf', Buffer.from('%PDF-1.7')],
    ['truncated.jpg', 'image/jpeg', jpeg.subarray(0, 4)],
    ['truncated.png', 'image/png', png.subarray(0, 8)],
    ['fake.doc', 'application/msword', Buffer.alloc(512)],
    ['fake.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', Buffer.from('renamed html')],
    ['fake.webp', 'image/webp', Buffer.from('RIFFxxxxxxxxWEBPxxxx')],
  ] as const)('rejects inconsistent or truncated %s content', (name, type, bytes) => {
    expect(() => assertPrivateUploadContent({ name, type, size: bytes.length }, bytes, max)).toThrow();
  });
  it('rejects incomplete byte reads and unsafe byte limits', () => {
    const file = { name: 'synthetic.pdf', type: 'application/pdf', size: pdf.length };
    expect(() => assertPrivateUploadContent({ ...file, size: pdf.length + 1 }, pdf, max)).toThrow();
    expect(() => assertPrivateUploadContent(file, pdf, Number.NaN)).toThrow();
    expect(() => assertPrivateUploadContent(file, pdf, 1)).toThrow();
  });
  it('rejects spoofed content before creating the private storage root', async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), 'za-upload-admission-'));
    const root = path.join(parent, 'not-created');
    vi.stubEnv('PRIVATE_UPLOAD_ROOT', root);
    vi.stubEnv('PRIVATE_OBJECT_STORAGE_PROVIDER', 'local-private');
    try {
      await expect(savePrivateUpload(new File(['<html>not a PDF</html>'], 'fake.pdf', { type: 'application/pdf' }), 'synthetic-application')).rejects.toThrow('content');
      await expect(access(root)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await rm(parent, { recursive: true, force: true }); }
  });
});
