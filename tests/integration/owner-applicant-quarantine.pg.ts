import crypto from 'node:crypto';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
const storage = vi.hoisted(() => ({ headVersion: vi.fn(), getAuthorized: vi.fn() }));
const authority = vi.hoisted(() => ({ allowed: true, sensitive: false }));
const documentAuthority = vi.hoisted(() => ({ user: { id: '', organizationId: '' }, roles: ['ADMIN'], permissions: new Set(['document.update']) }));
vi.mock('../../src/lib/hr/permissions/authorize', () => ({ requirePermission: async () => documentAuthority }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('../../src/lib/hr/storage', async original => ({ ...await original<object>(), hrObjectStorage: () => storage }));
vi.mock('../../src/lib/hr/recruitment/stage-access', () => ({ requireRecruitmentRead: async () => { if (!authority.allowed) throw new Error('Unauthorized'); return { email: 'synthetic@example.test' }; }, canReadRecruitmentSensitive: async () => authority.sensitive }));
import { prisma } from '../../src/lib/prisma';
import { POST } from '../../src/app/api/internal/hr/document-scan/route';
import { GET } from '../../src/app/api/admin/applications/[applicationId]/uploads/[documentId]/route';
import { NextRequest } from 'next/server';
import { recordDocumentScanAction } from '../../src/app/hr/admin/documents/actions';
const secret = 'synthetic-applicant-scanner-'.repeat(4), bytes = Buffer.from('synthetic document bytes only');
const checksum = crypto.createHash('sha256').update(bytes).digest('hex');
beforeEach(async () => {
  const url = new URL(process.env.DATABASE_URL!);
  expect([process.env.APP_ENV, url.hostname, url.port]).toEqual(['test', '127.0.0.1', '55439']);
  expect(['/za_mission_20261130', '/zentric_owner_runtime_archive', '/zentric_purge_acceptance_final', '/zentric_final_release_acceptance_20261214']).toContain(url.pathname);
  const [r] = await prisma.$queryRawUnsafe<Array<{ directory: string }>>("SELECT current_setting('data_directory') AS directory");
  const disposableDirectory = process.env.LOCAL_TEST_POSTGRES_DATA_DIR ?? '../level2/ZA-LEVEL2-PRODUCTION-ACCEPTANCE-AND-RELEASE-READINESS/pg-data';
  expect(path.resolve(r.directory)).toBe(path.resolve(disposableDirectory));
  vi.clearAllMocks(); authority.allowed = true; authority.sensitive = false;
  for (const [key, value] of Object.entries({ OBJECT_STORAGE_PROVIDER: 'aws-s3', OBJECT_STORAGE_REGION: 'us-east-2', AWS_ACCOUNT_ID: '123456789012', MALWARE_SCANNER_PROVIDER: 'aws-guardduty-s3', DOCUMENT_SCANNER_SECRET: secret })) vi.stubEnv(key, value);
});
afterEach(() => vi.unstubAllEnvs()); afterAll(async () => prisma.$disconnect());
async function fixture(kind = 'Stage 1 CV') {
  const run = crypto.randomUUID();
  const applicant = await prisma.applicant.create({ data: { fullName: 'Synthetic applicant', email: `${run}@example.test` } });
  const app = await prisma.jobApplication.create({ data: { applicationId: `synthetic-${run}`, applicantId: applicant.id, roleAppliedFor: 'Synthetic', status: 'Application Submitted' } });
  const doc = await prisma.uploadedDocument.create({ data: { applicationId: app.id, kind, fileName: 'synthetic.pdf', mimeType: 'application/pdf', sizeBytes: bytes.length, provider: 'aws-s3', storageKey: `quarantine/applicants/${run}.pdf`, storageBucket: 'synthetic-bucket', storageVersionId: `version-${run}`, storageEtag: 'synthetic-etag', checksum } });
  storage.headVersion.mockResolvedValue({ sizeBytes: bytes.length, versionId: doc.storageVersionId, eTag: doc.storageEtag, checksum, scanStatus: 'NO_THREATS_FOUND' });
  storage.getAuthorized.mockResolvedValue(bytes);
  const event = { id: `event-${run}`, account: '123456789012', region: 'us-east-2', source: 'aws.guardduty', 'detail-type': 'GuardDuty Malware Protection Object Scan Result', detail: { schemaVersion: '1.0', scanStatus: 'COMPLETED', resourceType: 'S3_OBJECT', s3ObjectDetails: { bucketName: doc.storageBucket, objectKey: doc.storageKey, versionId: doc.storageVersionId, eTag: doc.storageEtag }, scanResultDetails: { scanResultStatus: 'NO_THREATS_FOUND' } } };
  const scan = (payload: unknown = event, authorized = true) => POST(new Request('http://localhost/api/internal/hr/document-scan', { method: 'POST', headers: { authorization: `Bearer ${authorized ? secret : 'wrong'}`, 'content-type': 'application/json' }, body: JSON.stringify(payload) }));
  const get = (applicationId = app.id) => GET(new NextRequest('http://localhost/document'), { params: Promise.resolve({ applicationId, documentId: doc.id }) });
  return { app, doc, event, scan, get };
}
it('requires authenticated callback and matching version/tag; atomically releases once and audits successful authorized downloads', async () => {
  const f = await fixture(); expect((await f.get()).status).toBe(423); expect(storage.getAuthorized).not.toHaveBeenCalled();
  expect((await f.scan(f.event, false)).status).toBe(401);
  storage.headVersion.mockResolvedValue({ sizeBytes: bytes.length, versionId: f.doc.storageVersionId, eTag: f.doc.storageEtag, checksum });
  expect((await f.scan()).status).toBe(409);
  storage.headVersion.mockResolvedValue({ sizeBytes: bytes.length, versionId: f.doc.storageVersionId, eTag: f.doc.storageEtag, checksum, scanStatus: 'NO_THREATS_FOUND' });
  expect((await f.scan()).status).toBe(200); expect(await (await f.scan()).json()).toMatchObject({ alreadyRecorded: true });
  expect(await prisma.auditLog.count({ where: { applicationId: f.app.id, action: 'Applicant document scan completed' } })).toBe(1);
  authority.allowed = false; expect((await f.get()).status).toBe(401); expect(storage.getAuthorized).not.toHaveBeenCalled();
  authority.allowed = true; expect((await f.get('foreign-application')).status).toBe(404);
  expect((await f.get()).status).toBe(200); expect(storage.getAuthorized).toHaveBeenCalledWith(expect.objectContaining({ versionId: f.doc.storageVersionId }));
  await expect(prisma.uploadedDocument.update({ where: { id: f.doc.id }, data: { storageKey: 'changed' } })).rejects.toThrow('custody is immutable');
  await expect(prisma.uploadedDocument.update({ where: { id: f.doc.id }, data: { scanStatus: 'FAILED', releasedAt: null } })).rejects.toThrow('terminal');
});
it.each(['THREATS_FOUND', 'UNSUPPORTED', 'FAILED', 'ACCESS_DENIED'])('keeps %s documents blocked', async result => {
  const f = await fixture(); f.event.detail.scanResultDetails.scanResultStatus = result;
  storage.headVersion.mockRejectedValue(new Error('AccessDenied: unsafe version'));
  expect(storage.headVersion).not.toHaveBeenCalled();
  expect((await f.scan()).status).toBe(200); expect((await f.get()).status).toBe(423); expect(storage.getAuthorized).not.toHaveBeenCalled(); expect(storage.headVersion).not.toHaveBeenCalled();
});
it('rejects forged versions and generic release, and preserves sensitive controls on replacement files without stage links', async () => {
  const f = await fixture('Stage 6 Identity Document');
  expect((await f.scan({ ...f.event, id: 'forged', detail: { ...f.event.detail, s3ObjectDetails: { ...f.event.detail.s3ObjectDetails, versionId: 'wrong' } } })).status).toBe(409);
  expect((await f.scan({ versionId: f.doc.id, status: 'CLEAN', provider: 'synthetic', reason: 'Not a managed scan' })).status).toBe(409);
  expect((await f.scan()).status).toBe(200); expect((await f.get()).status).toBe(403); expect(storage.getAuthorized).not.toHaveBeenCalled();
  authority.sensitive = true; expect((await f.get()).status).toBe(200);
});
it('restricts superseded Stage 2 documents to sensitive readers, preserving current-document access on reuse', async () => {
  const f = await fixture('Stage 2 Primary ID Document');
  expect((await f.scan()).status).toBe(200);
  const stage = await prisma.hiringStage.create({ data: {
    applicationId: f.app.id, stageKey: 'identity', stageOrder: 2, title: 'Stage 2', status: 'Under Review',
  } });
  const submission = { stageId: stage.id, payload: {}, status: 'Under Review' };
  await prisma.stageSubmission.create({ data: { ...submission, version: 1,
    documents: { create: { uploadedDocumentId: f.doc.id } },
  } });
  expect((await f.get()).status).toBe(200);
  const corrected = await prisma.stageSubmission.create({ data: { ...submission, version: 2 } });
  storage.getAuthorized.mockClear();
  expect((await f.get()).status).toBe(403);
  expect(storage.getAuthorized).not.toHaveBeenCalled();
  authority.sensitive = true;
  expect((await f.get()).status).toBe(200);
  await prisma.applicantDocument.create({ data: { submissionId: corrected.id, uploadedDocumentId: f.doc.id } });
  authority.sensitive = false;
  expect((await f.get()).status).toBe(200);
});
it('rejects NULL-bypass clean certification at the database boundary', async () => {
  const f = await fixture();
  await expect(prisma.uploadedDocument.update({ where: { id: f.doc.id }, data: { scanStatus: 'CLEAN', scanCompletedAt: new Date(), releasedAt: new Date() } })).rejects.toThrow();
  expect((await prisma.uploadedDocument.findUniqueOrThrow({ where: { id: f.doc.id } })).scanStatus).toBe('PENDING');
});
it('rolls back release when scan audit persistence fails', async () => {
  const f = await fixture();
  await prisma.$executeRawUnsafe(`CREATE FUNCTION owner_applicant_scan_audit_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."applicationId" = '${f.app.id}' AND NEW.action = 'Applicant document scan completed' THEN RAISE EXCEPTION 'synthetic audit fault'; END IF; RETURN NEW; END $$`);
  await prisma.$executeRawUnsafe('CREATE TRIGGER owner_applicant_scan_audit_fault BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION owner_applicant_scan_audit_fault()');
  try { expect((await f.scan()).status).toBe(409); expect((await prisma.uploadedDocument.findUniqueOrThrow({ where: { id: f.doc.id } })).scanStatus).toBe('PENDING'); }
  finally { await prisma.$executeRawUnsafe('DROP TRIGGER owner_applicant_scan_audit_fault ON "AuditLog"'); await prisma.$executeRawUnsafe('DROP FUNCTION owner_applicant_scan_audit_fault()'); }
});
it('records a single terminal result under concurrent duplicate delivery', async () => {
  const f = await fixture(); const responses = await Promise.all([f.scan(), f.scan()]);
  expect(responses.some(r => r.status === 200)).toBe(true); expect(responses.every(r => [200, 409].includes(r.status))).toBe(true);
  expect(await prisma.auditLog.count({ where: { applicationId: f.app.id, action: 'Applicant document scan completed' } })).toBe(1);
  expect(await (await f.scan()).json()).toMatchObject({ alreadyRecorded: true });
});

it('requires exact live clean evidence for managed employee versions and records unsafe results when reads are denied', async () => {
  const run = crypto.randomUUID();
  const org = await prisma.hrOrganization.create({ data: { slug: `managed-${run}`, name: 'Synthetic managed document' } });
  const user = await prisma.hrUser.create({ data: { organizationId: org.id, email: `${run}@example.test`, status: 'ACTIVE' } });
  const employee = await prisma.hrEmployee.create({ data: { organizationId: org.id, userId: user.id, employeeNumber: 'SYNTHETIC', legalFirstName: 'Synthetic', lastName: 'Employee', employmentStatus: 'ACTIVE' } });
  const document = await prisma.hrEmployeeDocument.create({ data: { organizationId: org.id, employeeId: employee.id, category: 'OTHER', title: 'Synthetic managed document', createdById: user.id } });
  const version = await prisma.hrEmployeeDocumentVersion.create({ data: { organizationId: org.id, documentId: document.id, version: 1, originalFileName: 'synthetic.pdf', displayFileName: 'synthetic.pdf', contentType: 'application/pdf', sizeBytes: bytes.length, storageProvider: 'aws-s3', storageBucket: 'synthetic-bucket', storageKey: `quarantine/documents/${run}`, storageVersionId: run, storageEtag: 'etag', checksum, uploadedById: user.id } });
  const f = await fixture();
  f.event.detail.s3ObjectDetails = { bucketName: 'synthetic-bucket', objectKey: version.storageKey, versionId: run, eTag: 'etag' };
  documentAuthority.user = { id: user.id, organizationId: org.id };
  const manual = new FormData();
  for (const [key, value] of Object.entries({ versionId: version.id, status: 'CLEAN', provider: 'manual', reason: 'Synthetic manual release attempt' })) manual.set(key, value);
  await expect(recordDocumentScanAction(manual)).rejects.toThrow('authenticated managed scanner');
  expect((await prisma.hrEmployeeDocumentVersion.findUniqueOrThrow({ where: { id: version.id } })).scanStatus).toBe('PENDING');
  for (const change of [{ storageBucket: 'other' }, { storageVersionId: 'other' }, { storageEtag: 'other' }]) {
    await expect(prisma.hrEmployeeDocumentVersion.update({ where: { id: version.id }, data: { ...change, scanStatus: 'CLEAN', scanCompletedAt: new Date(), releasedAt: new Date() } })).rejects.toThrow('storage custody is immutable');
  }
  const metadata = { checksum, sizeBytes: bytes.length, versionId: run, eTag: 'etag', scanStatus: 'NO_THREATS_FOUND' };
  for (const change of [{ scanStatus: undefined }, { versionId: 'wrong' }, { eTag: 'wrong' }, { sizeBytes: 0 }, { checksum: 'wrong' }]) {
    storage.headVersion.mockResolvedValue({ ...metadata, ...change });
    expect((await f.scan()).status).toBe(409);
    expect((await prisma.hrEmployeeDocumentVersion.findUniqueOrThrow({ where: { id: version.id } })).scanStatus).toBe('PENDING');
  }
  storage.headVersion.mockRejectedValue(new Error('AccessDenied: unsafe object'));
  storage.headVersion.mockClear();
  f.event.detail.scanResultDetails.scanResultStatus = 'THREATS_FOUND';
  expect((await f.scan()).status).toBe(200);
  expect(storage.headVersion).not.toHaveBeenCalled();
  expect((await prisma.hrEmployeeDocumentVersion.findUniqueOrThrow({ where: { id: version.id } })).scanStatus).toBe('QUARANTINED');
  expect(await prisma.hrAuditEvent.count({ where: { entityId: version.id, action: 'hr.document.scan.completed' } })).toBe(1);
});
