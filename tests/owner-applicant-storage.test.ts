import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const storage = vi.hoisted(() => ({ quarantineUpload: vi.fn(), headVersion: vi.fn(), getAuthorized: vi.fn(), deleteVersion: vi.fn() }));
vi.mock('../src/lib/hr/storage', async original => ({ ...await original<object>(), hrObjectStorage: () => storage }));
import { readPrivateUpload, savePrivateUpload, assertPrivateUploadStorageConfigured } from '../src/lib/storage';
const bytes = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\nstartxref\n9\n%%EOF\n');
const checksum = createHash('sha256').update(bytes).digest('hex');
const custody = { storageBucket: 'synthetic-bucket', storageVersionId: 'immutable-v1', storageEtag: 'etag1', checksum,
  scanStatus: 'CLEAN', scanCompletedAt: new Date(), releasedAt: new Date(), scanProvider: 'aws-guardduty-s3', providerScanEventId: 'event1', providerScanStatus: 'NO_THREATS_FOUND' };
const metadata = { versionId: 'immutable-v1', eTag: 'etag1', checksum, sizeBytes: bytes.length, scanStatus: 'NO_THREATS_FOUND' };
beforeEach(() => { vi.clearAllMocks(); vi.stubEnv('OBJECT_STORAGE_PROVIDER', 'aws-s3'); vi.stubEnv('PRIVATE_OBJECT_STORAGE_PROVIDER', 'aws-s3'); vi.stubEnv('OBJECT_STORAGE_BUCKET', 'synthetic-bucket'); vi.stubEnv('OBJECT_STORAGE_REGION', 'us-east-2'); vi.stubEnv('AWS_ACCOUNT_ID', '123456789012'); vi.stubEnv('MALWARE_SCANNER_PROVIDER', 'aws-guardduty-s3'); storage.headVersion.mockResolvedValue(metadata); storage.getAuthorized.mockResolvedValue(bytes); storage.quarantineUpload.mockImplementation(async (key: string) => ({ provider: 'aws-s3', bucket: 'synthetic-bucket', key, versionId: 'immutable-v1', eTag: 'etag1', checksum, writeVerification: { checksum, sizeBytes: bytes.length } })); });
afterEach(() => vi.unstubAllEnvs());
describe('owner-approved applicant quarantine', () => {
  it('writes under the existing scan prefix and records pending immutable custody', async () => {
    const upload = await savePrivateUpload(new File([bytes], 'cv.pdf', { type: 'application/pdf' }), 'app-1');
    expect(upload).toMatchObject({ scanStatus: 'PENDING', storageVersionId: 'immutable-v1', checksum });
    expect(upload.storageKey).toMatch(/^quarantine\/applicants\/app-1\//);
    expect(storage.quarantineUpload).toHaveBeenCalledWith(upload.storageKey, expect.any(Uint8Array), 'application/pdf', checksum);
    await expect(readPrivateUpload(upload.storageKey, upload.provider, upload)).rejects.toThrow('quarantined');
    expect(storage.getAuthorized).not.toHaveBeenCalled();
  });
  it.each(['PENDING', 'QUARANTINED', 'FAILED', 'UNKNOWN'])('never reads %s objects', async scanStatus => {
    await expect(readPrivateUpload('quarantine/applicants/app/file.pdf', 'aws-s3', { ...custody, scanStatus })).rejects.toThrow('quarantined');
    expect(storage.headVersion).not.toHaveBeenCalled();
  });
  it.each(['storageVersionId', 'storageBucket', 'storageEtag', 'checksum', 'releasedAt', 'scanCompletedAt', 'providerScanEventId', 'scanProvider', 'providerScanStatus'] as const)('blocks CLEAN with missing %s evidence', async field => {
    await expect(readPrivateUpload('quarantine/applicants/app/file.pdf', 'aws-s3', { ...custody, [field]: null })).rejects.toThrow('quarantined');
    expect(storage.getAuthorized).not.toHaveBeenCalled();
  });
  it.each([undefined, 'THREATS_FOUND', 'FAILED', 'UNSUPPORTED', 'ACCESS_DENIED'])('blocks absent or nonclean live tag %s', async scanStatus => {
    storage.headVersion.mockResolvedValue({ ...metadata, scanStatus });
    await expect(readPrivateUpload('quarantine/applicants/app/file.pdf', 'aws-s3', custody)).rejects.toThrow('quarantined');
    expect(storage.getAuthorized).not.toHaveBeenCalled();
  });
  it('reads only the exact released version and checks actual bytes', async () => {
    const result = await readPrivateUpload('quarantine/applicants/app/file.pdf', 'aws-s3', custody);
    expect(result.buffer).toEqual(bytes); expect(storage.getAuthorized).toHaveBeenCalledWith(expect.objectContaining({ versionId: 'immutable-v1', checksum }));
    storage.getAuthorized.mockResolvedValue(Buffer.alloc(bytes.length, 0));
    await expect(readPrivateUpload('quarantine/applicants/app/file.pdf', 'aws-s3', custody)).rejects.toThrow('quarantined');
  });
  it('rejects null S3 version without issuing unversioned cleanup', async () => {
    storage.quarantineUpload.mockResolvedValue({ provider: 'aws-s3', bucket: 'synthetic-bucket', key: 'quarantine/applicants/file.pdf', versionId: 'null', eTag: 'etag1', checksum });
    await expect(savePrivateUpload(new File([bytes], 'cv.pdf', { type: 'application/pdf' }), 'app')).rejects.toThrow('Immutable');
    expect(storage.deleteVersion).not.toHaveBeenCalled();
  });
  it('rejects mismatched private/shared adapters and local production storage', () => {
    vi.stubEnv('PRIVATE_OBJECT_STORAGE_PROVIDER', 's3-compatible'); expect(() => assertPrivateUploadStorageConfigured()).toThrow('incomplete');
    vi.stubEnv('APP_ENV', 'production'); vi.stubEnv('PRIVATE_OBJECT_STORAGE_PROVIDER', 'local-private'); vi.stubEnv('PRIVATE_UPLOAD_ROOT', 'synthetic-volume');
    expect(() => assertPrivateUploadStorageConfigured()).toThrow('require versioned AWS S3');
  });
});
