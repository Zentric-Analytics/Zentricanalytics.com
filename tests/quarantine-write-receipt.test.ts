import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DeleteObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { S3CompatibleHrStorage, verifyQuarantineUpload } from '../src/lib/hr/storage';
import { savePrivateUpload } from '../src/lib/storage';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
beforeEach(() => { vi.stubEnv('OBJECT_STORAGE_PROVIDER', 'aws-s3'); vi.stubEnv('OBJECT_STORAGE_BUCKET', 'synthetic-bucket'); vi.stubEnv('OBJECT_STORAGE_REGION', 'us-east-2'); });

it('accepts a checksum-acknowledged pending upload when quarantine reads are denied', async () => {
  for (const [name, value] of Object.entries({ APP_ENV: 'staging', OBJECT_STORAGE_PROVIDER: 'aws-s3', PRIVATE_OBJECT_STORAGE_PROVIDER: 'aws-s3', OBJECT_STORAGE_BUCKET: 'synthetic-bucket', OBJECT_STORAGE_REGION: 'us-east-2', AWS_ACCOUNT_ID: '123456789012', MALWARE_SCANNER_PROVIDER: 'aws-guardduty-s3' })) vi.stubEnv(name, value);
  const bytes = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\nstartxref\n9\n%%EOF\n');
  const checksum = createHash('sha256').update(bytes).digest('base64');
  const send = vi.fn(async (command: unknown) => {
    if (command instanceof PutObjectCommand) return { VersionId: 'immutable-v1', ETag: '"etag1"', ChecksumSHA256: checksum };
    throw new Error('AccessDenied: pending objects cannot be read');
  });
  const adapter = new S3CompatibleHrStorage({ send } as never);
  const upload = adapter.quarantineUpload.bind(adapter), head = adapter.headVersion.bind(adapter), remove = adapter.deleteVersion.bind(adapter);
  vi.spyOn(S3CompatibleHrStorage.prototype, 'quarantineUpload').mockImplementation(upload);
  vi.spyOn(S3CompatibleHrStorage.prototype, 'headVersion').mockImplementation(head);
  vi.spyOn(S3CompatibleHrStorage.prototype, 'deleteVersion').mockImplementation(remove);
  const result = await savePrivateUpload(new File([bytes], 'cv.pdf', { type: 'application/pdf' }), 'synthetic-app');
  expect(result).toMatchObject({ scanStatus: 'PENDING', storageVersionId: 'immutable-v1' });
  expect(send).toHaveBeenCalledTimes(1);
  expect((send.mock.calls[0][0] as PutObjectCommand).input.ChecksumSHA256).toBe(checksum);
});

it.each([undefined, 'wrong-checksum'])('rejects missing/conflicting checksum acknowledgement %s and only cleans the exact version', async acknowledgement => {
  const bytes = Buffer.from('synthetic'), checksum = createHash('sha256').update(bytes).digest('hex');
  const send = vi.fn(async (command: unknown) => command instanceof PutObjectCommand ? { VersionId: 'exact-v1', ETag: '"etag"', ChecksumSHA256: acknowledgement } : {});
  await expect(new S3CompatibleHrStorage({ send } as never).quarantineUpload('quarantine/test', bytes, 'text/plain', checksum)).rejects.toThrow('acknowledgement');
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0]).toBeInstanceOf(DeleteObjectCommand);
  expect((send.mock.calls[1][0] as DeleteObjectCommand).input.VersionId).toBe('exact-v1');
});

it.each([undefined, '', 'null', ' '])('rejects nonimmutable version %s without unversioned cleanup or reads', async versionId => {
  const bytes = Buffer.from('synthetic'), checksum = createHash('sha256').update(bytes).digest('hex');
  const send = vi.fn(async () => ({ VersionId: versionId, ETag: 'etag', ChecksumSHA256: Buffer.from(checksum, 'hex').toString('base64') }));
  const storage = new S3CompatibleHrStorage({ send } as never);
  await expect(storage.quarantineUpload('quarantine/test', bytes, 'text/plain', checksum)).rejects.toThrow('acknowledgement');
  expect(send).toHaveBeenCalledTimes(1);
  await expect(storage.deleteVersion({ provider: 'aws-s3', key: 'quarantine/test', versionId, checksum })).rejects.toThrow('immutable');
  await expect(storage.headVersion({ provider: 'aws-s3', key: 'quarantine/test', versionId, checksum })).rejects.toThrow('immutable');
  expect(send).toHaveBeenCalledTimes(1);
});

it('rejects checksum/byte mismatch before contacting the provider', async () => {
  const send = vi.fn();
  await expect(new S3CompatibleHrStorage({ send } as never).quarantineUpload('quarantine/test', Buffer.from('bytes'), 'text/plain', 'a'.repeat(64))).rejects.toThrow('bytes');
  expect(send).not.toHaveBeenCalled();
});

it('rejects a missing write receipt without attempting a pending read', async () => {
  const send = vi.fn(); const storage = new S3CompatibleHrStorage({ send } as never);
  await expect(verifyQuarantineUpload(storage, { provider: 'aws-s3', bucket: 'synthetic-bucket', key: 'quarantine/test', versionId: 'v1', eTag: 'etag', checksum: 'a'.repeat(64) }, 4, 'a'.repeat(64))).rejects.toThrow('verification');
  expect(send).not.toHaveBeenCalled();
});

it('preserves metadata verification for compatible object stores', async () => {
  vi.stubEnv('OBJECT_STORAGE_PROVIDER', 's3-compatible');
  const headVersion = vi.fn(async () => ({ sizeBytes: 4, checksum: 'hash' }));
  const location = { provider: 's3-compatible', key: 'quarantine/test', checksum: 'hash' };
  await verifyQuarantineUpload({ headVersion } as never, location, 4, 'hash');
  expect(headVersion).toHaveBeenCalledWith(location);
  await expect(verifyQuarantineUpload({ headVersion } as never, location, 5, 'hash')).rejects.toThrow('verification');
});
