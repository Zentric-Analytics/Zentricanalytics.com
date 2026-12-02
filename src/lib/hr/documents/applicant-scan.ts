import { prisma } from '@/lib/prisma';
import { applicantObjectLocation } from '@/lib/storage';
import { hrObjectStorage, hrStorageProvider } from '@/lib/hr/storage';
import { assertExactScanTarget, type MalwareScanResult } from './malware-scanner';

/** Reuses the authenticated managed callback. No synthetic applicant release path. */
export async function recordApplicantScan(result: MalwareScanResult): Promise<boolean | null> {
  const candidates = await prisma.uploadedDocument.findMany({ where: {
    provider: 'aws-s3', storageBucket: result.location.bucket,
    storageKey: result.location.key, storageVersionId: result.location.versionId,
  }, take: 2 });
  if (!candidates.length) return null;
  if (candidates.length !== 1 || hrStorageProvider() !== 'aws-s3' || !result.location.key.startsWith('quarantine/applicants/')) throw new Error('Ambiguous applicant scan custody.');
  const document = candidates[0];
  const location = applicantObjectLocation(document);
  assertExactScanTarget(result, location);
  // Negative authenticated results only block access. Pending/unsafe objects may
  // be unreadable under tag-based bucket policy; they must never be released.
  if (result.status === 'CLEAN') {
    const metadata = await hrObjectStorage().headVersion(location);
    if (metadata.versionId !== location.versionId || metadata.eTag !== location.eTag || metadata.sizeBytes !== document.sizeBytes || metadata.checksum !== document.checksum) throw new Error('Applicant object custody mismatch.');
    if (metadata.scanStatus !== 'NO_THREATS_FOUND') throw new Error('Applicant provider scan evidence missing or conflicting.');
  }
  return prisma.$transaction(async tx => {
    const current = await tx.uploadedDocument.findUniqueOrThrow({ where: { id: document.id } });
    if (current.providerScanEventId === result.eventId && current.scanStatus === result.status && current.providerScanStatus === result.providerStatus) return false;
    if (current.scanStatus !== 'PENDING') throw new Error('Conflicting terminal applicant scan.');
    const now = new Date();
    const claimed = await tx.uploadedDocument.updateMany({ where: { id: document.id, scanStatus: 'PENDING' }, data: {
      scanStatus: result.status, scanCompletedAt: now, scanProvider: result.provider,
      providerScanEventId: result.eventId, providerScanStatus: result.providerStatus,
      releasedAt: result.status === 'CLEAN' ? now : null,
    } });
    if (claimed.count !== 1) throw new Error('Concurrent applicant scan conflict.');
    await tx.auditLog.create({ data: { applicationId: document.applicationId, actorType: 'system',
      action: 'Applicant document scan completed', metadata: { documentId: document.id,
        eventId: result.eventId, scanStatus: result.status, provider: result.provider,
        providerStatus: result.providerStatus, storageVersionId: document.storageVersionId },
    } });
    return true;
  }, { isolationLevel: 'Serializable' });
}
