import crypto from 'node:crypto';
import { afterAll, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';

// Only the Next request/cache/navigation adapters are replaced. Sessions,
// authorization, workflow services, audits and persistence remain real.
const request = vi.hoisted(() => ({ cookies: new Map<string, string>(), ip: '127.0.0.1' }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (key: string) => request.cookies.has(key) ? { value: request.cookies.get(key)! } : undefined, set: (key: string, value: string) => { request.cookies.set(key, value); }, delete: (key: string) => { request.cookies.delete(key); } }),
  headers: async () => new Headers({ 'x-forwarded-for': request.ip }),
}));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', () => ({ usePathname: () => '/track/portal', redirect: (url: string) => { throw Object.assign(new Error('NEXT_REDIRECT'), { url, digest: 'NEXT_REDIRECT' }); }, forbidden: () => { throw new Error('FORBIDDEN'); } }));

import { prisma } from '../../src/lib/prisma';
import { PDFDocument } from 'pdf-lib';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { submitStage1Application } from '@/app/apply/actions';
import { initialStage1FormState } from '@/app/apply/form-state';
import { requestAccessCode, verifyAccessCode, submitStage2, submitStage3, submitStage5, submitStage6, submitHistoricalEligibilityEvidence, submitStage7 } from '@/app/track/actions';
import { adminStage1Action, adminStage2Action, adminStage2IdentityVerificationAction, adminStage3Action, adminStage3InstructionAction, adminStage5AgreementAction, adminStage5Action, adminStage6Action, adminStage7Action, adminStage8Action, saveStage5DraftFormAction } from '@/app/admin/applications/actions';
import { stage2IdTypeOptions, stage8ChecklistKeys } from '@/lib/hiring';
import { createVacancy, transitionVacancy, vacancyInput } from '@/lib/hr/recruitment/vacancies';
import { createOffer, approveOffer, issueOffer, acceptOffer, submitOfferForApproval } from '@/lib/hr/recruitment/offers';
import { evaluateFinalHiringReadiness, finalHiringSnapshot } from '@/lib/hr/recruitment/final-hiring';
import { withOfferAcceptanceRetry } from '@/lib/hr/recruitment/acceptance-retry';
import { createHrSession, getAuthenticatedHrUser, HR_SESSION_COOKIE } from '@/lib/hr/auth/session';
import { canAccessEmployee } from '@/lib/hr/permissions/authorize';
import { hashHrPassword, sealHrCredential } from '@/lib/hr/auth/crypto';
import { generateTotpSecret, totpCode } from '@/lib/hr/auth/totp';
import { nextRecruitmentPublicNumber } from '../../src/lib/hr/recruitment/public-number';

import { POST as scanDocument } from '@/app/api/internal/hr/document-scan/route';
import { GET as readDocument } from '@/app/api/admin/applications/[applicationId]/uploads/[documentId]/route';
import { NextRequest } from 'next/server';
import { handoverAction } from '@/app/hr/admin/handovers/[id]/actions';
import { HandoverEvidenceBlocked, requireApplicationHandoverVerification } from '@/lib/hr/recruitment/verification-evidence';
import { createLinkedEmployeeInvitation } from '@/lib/hr/recruitment/employee-access';
import { hrEmailContent, processHrOutboxItem } from '@/lib/hr/notifications/worker';
import { createQueueDispatcher } from '@/lib/hr/notifications/dispatch-engine';
import Portal from '@/app/track/portal/page';
import { CANDIDATE_SESSION_COOKIE } from '@/lib/candidate-session';
import { loadStageNoticeHistory } from '@/lib/hr/notifications/recruitment-stage-notice';
import { acceptInvitationAction } from '@/app/hr/invitation/actions';
import { hrLoginAction, hrMfaAction } from '@/app/hr/login/actions';
import { enableMfaAction } from '@/app/hr/security/actions';
import { activateLinkedEmployeeAction, confirmCompanyMailboxAccessAction, requestPersonalEmailVerificationAction, sendCompanyMailboxSetupAction } from '@/app/hr/recruitment/[id]/access/actions';
import { verifyEmployeePersonalEmailAction } from '@/app/employee-email-verification/[token]/actions';
import EmployeeDashboard from '@/app/hr/employee/page';
import EmployeeProfilePage from '@/app/hr/employee/profile/page';
import { assignHrRoleAction, revokeHrRoleAction } from '@/app/hr/admin/users/actions';
import { endEmploymentAction } from '@/app/hr/admin/employees/actions';
import { renderToStaticMarkup } from 'react-dom/server';
import { unsealHrCredential } from '@/lib/hr/auth/crypto';

const managedStorage = vi.hoisted(() => ({ headVersion: vi.fn(), getAuthorized: vi.fn(), quarantineUpload: vi.fn(), objects: new Map<string, { bytes: Uint8Array; versionId: string; eTag: string; checksum: string; bucket: string }>() }));
vi.mock('@/lib/hr/storage', async original => ({ ...await original<object>(), hrObjectStorage: () => managedStorage }));

// Capture outbound mail for the synthetic recipient. Candidate authentication
// still uses the real access-code hash, consumption and session logic.
const mail = vi.hoisted(() => ({ messages: [] as { to: string; template: string; body: string }[] }));
vi.mock('@/lib/email', async original => ({
  ...await original<typeof import('@/lib/email')>(),
  sendAndRecordEmail: async (message: { to: string; template: string; body: string }) => {
    mail.messages.push(message);
    return { status: 'simulated' };
  },
}));
afterAll(async () => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); await prisma.$disconnect(); });

const transact = <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) =>
  prisma.$transaction(work, { isolationLevel: 'Serializable' });

function form(values: Record<string, string | File>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}
function checked(...keys: string[]) {
  return Object.fromEntries(keys.map(key => [key, 'on']));
}
async function expectRedirect(result: Promise<unknown>, url: string) {
  await expect(result).rejects.toMatchObject({ message: 'NEXT_REDIRECT', url: expect.stringContaining(url) });
}

it('continues one public application through signed recruitment stages and enforces the final hiring gate', async () => {
  const target = new URL(process.env.DATABASE_URL ?? 'postgresql://missing/missing');
  expect([process.env.APP_ENV, target.hostname, target.port]).toEqual(['test', '127.0.0.1', '55439']);
  expect(['/za_mission_20261130', '/zentric_owner_runtime_archive', '/zentric_purge_acceptance_final', '/zentric_final_release_acceptance_20261214', '/zentric_ui_parity_baseline', '/zentric_ui_parity_candidate']).toContain(target.pathname);
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected external network access'); }));
  const uploadRoot = await mkdtemp(join(tmpdir(), 'zentric-journey-documents-'));
  vi.stubEnv('PRIVATE_UPLOAD_ROOT', uploadRoot);
  try {
    const run = crypto.randomUUID();
    request.cookies.clear();
    request.ip = `127.${crypto.randomInt(1, 255)}.${crypto.randomInt(1, 255)}.${crypto.randomInt(1, 255)}`;
    const org = await prisma.hrOrganization.upsert({ where: { slug: 'zentric-analytics' }, update: {}, create: { slug: 'zentric-analytics', name: 'Synthetic employer' } });
    const role = await prisma.hrRole.upsert({ where: { organizationId_key: { organizationId: org.id, key: 'ADMIN' } }, update: {}, create: { organizationId: org.id, key: 'ADMIN', name: 'Synthetic administrator' } });
    const addReviewer = (label: string) => prisma.hrUser.create({ data: {
      organizationId: org.id, email: label + '-' + run + '@example.test', status: 'ACTIVE',
      mfaEnabled: true, mfaSecretEncrypted: sealHrCredential(generateTotpSecret()),
    } });
    const primaryAddress = 'primary-journey@example.test';
    const primaryTotp = generateTotpSecret();
    const secret = sealHrCredential(primaryTotp);
    const primaryPassword = 'Synthetic primary administrator password';
    const passwordHash = await hashHrPassword(primaryPassword);
    const hr = await prisma.hrUser.upsert({
      where: { organizationId_email: { organizationId: org.id, email: primaryAddress } },
      update: { passwordHash, mfaEnabled: true, mfaSecretEncrypted: secret, mfaLastUsedStep: null },
      create: { organizationId: org.id, email: primaryAddress, status: 'ACTIVE', isPrimaryAdmin: true, passwordHash,
        mfaEnabled: true, mfaSecretEncrypted: secret },
    });
    const approver = await addReviewer('approver');
    const reviewerRole = await prisma.hrUserRole.upsert({
      where: { userId_roleId: { userId: hr.id, roleId: role.id } },
      update: { revokedAt: null }, create: { userId: hr.id, roleId: role.id },
    });
    await prisma.hrUserRole.create({ data: { userId: approver.id, roleId: role.id } });
    for (const key of ['vacancy.publish', 'application.review', 'offer.create', 'offer.submit', 'offer.approve', 'offer.issue', 'document.verify', 'handover.review', 'recruitment.admin', 'user.invite', 'employee.activate', 'employee.update', 'user.suspend', 'user.role.assign', 'user.role.revoke']) {
      const permission = await prisma.hrPermission.upsert({ where: { organizationId_key: { organizationId: org.id, key } }, update: {}, create: { organizationId: org.id, key } });
      await prisma.hrRolePermission.createMany({ data: [{ roleId: role.id, permissionId: permission.id }], skipDuplicates: true });
    }
    const actor = { organizationId: org.id, actorUserId: hr.id };
    const reason = 'Synthetic recruitment review';
    const department = await prisma.hrDepartment.create({ data: { organizationId: org.id,
      name: `Synthetic Software Engineering ${run}`, normalizedName: `synthetic software engineering ${run}` } });
    const jobPosition = await prisma.hrJobPosition.create({ data: { organizationId: org.id, departmentId: department.id,
      name: `Software Developer ${run}`, normalizedName: `software developer ${run}` } });
    const vacancy = await transact(tx => createVacancy(tx, { ...actor, actorUserId: approver.id, ...vacancyInput.parse({
      title: 'Junior Software Developer', departmentId: department.id, jobPositionId: jobPosition.id,
      responsibleHrUserId: hr.id, employmentType: 'FULL_TIME', workMode: 'REMOTE', numberOfOpenings: 2,
      description: 'Synthetic test of public intake and candidate authentication on PostgreSQL.', responsibilities: '', minimumQualifications: '',
      preferredQualifications: '', requiredDocuments: '', screeningQuestions: '',
    }) }));
    for (const [expectedVersion, to] of [[1, 'PENDING_APPROVAL'], [2, 'APPROVED'], [3, 'OPEN']] as const) {
      await transact(tx => transitionVacancy(tx, { ...actor, actorUserId: approver.id, vacancyId: vacancy.id, to, expectedVersion, reason }));
    }
    const email = 'candidate-' + run + '@example.test';
    const signatureName = 'Synthetic Candidate';
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText('Synthetic test document. No identity or eligibility is certified.');
    const file = new File([Buffer.from(await pdf.save())], 'synthetic.pdf', { type: 'application/pdf' });
    const submissionKey = 'intake-' + run;
    const intake = form({
      vacancySlug: vacancy.publicSlug, submissionKey, firstName: 'Synthetic', lastName: 'Candidate', email, role: 'Software Developer',
      phoneCountryIso: 'NG', phoneNational: '8030000000', residentialAddress: 'Synthetic Lagos address', employmentType: 'Full-time',
      workMode: 'Remote', skills: 'TypeScript', message: 'Synthetic intake through the public recruitment action.', signatureName,
      cv: file, ...checked('privacyConsent', 'declarationAccuracy', 'signatureConsent'),
    });
    await expectRedirect(submitStage1Application(initialStage1FormState, intake), '/apply?submitted=');
    const application = await prisma.jobApplication.findFirstOrThrow({ where: { vacancyId: vacancy.id, submissionKey } });
    const reference = application.applicationReference!;
    await expectRedirect(submitStage1Application(initialStage1FormState, intake), '/apply?submitted=' + reference);
    expect(await prisma.jobApplication.count({ where: { vacancyId: vacancy.id, submissionKey } })).toBe(1);
    expect(await prisma.hiringStage.count({ where: { applicationId: application.id } })).toBe(8);

    const tracking = { applicationId: reference, email };
    await expectRedirect(requestAccessCode(form(tracking)), '/track');
    const sent = mail.messages.find(message => message.to === email && message.template === 'access-code');
    const code = sent?.body.match(/\b\d{6}\b/)?.[0];
    expect(code).toMatch(/^\d{6}$/);
    await expectRedirect(verifyAccessCode(form({ ...tracking, code: code! })), '/track/portal');
    await expectRedirect(hrLoginAction(form({ email: primaryAddress, password: primaryPassword })), '/hr/login/authenticator');
    await expectRedirect(hrMfaAction(form({ code: totpCode(primaryTotp) })), '/hr');
    const primaryLoginSession = request.cookies.get(HR_SESSION_COOKIE)!;
    const scannerSecret = 'synthetic-journey-scanner-'.repeat(4);
    for (const [key, value] of Object.entries({ PRIVATE_OBJECT_STORAGE_PROVIDER: 'aws-s3', OBJECT_STORAGE_PROVIDER: 'aws-s3',
      OBJECT_STORAGE_BUCKET: 'synthetic-bucket', OBJECT_STORAGE_REGION: 'us-east-2', AWS_ACCOUNT_ID: '123456789012',
      MALWARE_SCANNER_PROVIDER: 'aws-guardduty-s3', DOCUMENT_SCANNER_SECRET: scannerSecret })) vi.stubEnv(key, value);
    managedStorage.quarantineUpload.mockImplementation(async (key: string, bytes: Uint8Array) => {
      const item = { bytes, versionId: `version-${crypto.randomUUID()}`, eTag: `etag-${crypto.randomUUID()}`,
        checksum: crypto.createHash('sha256').update(bytes).digest('hex'), bucket: 'synthetic-bucket' };
      managedStorage.objects.set(key, item);
      return { provider: 'aws-s3', bucket: item.bucket, key, versionId: item.versionId, eTag: item.eTag,
        checksum: item.checksum, writeVerification: { checksum: item.checksum, sizeBytes: bytes.byteLength } };
    });
    managedStorage.headVersion.mockImplementation(async (location: { key: string }) => {
      const item = managedStorage.objects.get(location.key);
      if (!item) throw Object.assign(new Error('Not found'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
      return { sizeBytes: item.bytes.byteLength, versionId: item.versionId, eTag: item.eTag,
        checksum: item.checksum, scanStatus: 'NO_THREATS_FOUND' };
    });
    managedStorage.getAuthorized.mockImplementation(async (location: { key: string }) => managedStorage.objects.get(location.key)?.bytes ?? new Uint8Array());
    async function approveStage(stageOrder: number, action: (data: FormData) => Promise<void>) {
      const current = await prisma.stageSubmission.findFirstOrThrow({ where: { stage: { applicationId: application.id, stageOrder } }, orderBy: { version: 'desc' } });
      await expectRedirect(action(form({ applicationDbId: application.id, action: 'approve', expectedSubmissionId: current.id })), stageOrder === 1 ? 'success=approved' : 'stage' + stageOrder + '_approved');
      return current;
    }
    await approveStage(1, adminStage1Action);
    const identityValues = {
      fullLegalName: signatureName, email, dateOfBirth: '1995-01-02', gender: 'Prefer not to say', nationality: 'Nigerian',
      stateOfOrigin: 'Lagos', stateOfResidence: 'Lagos', lga: 'Ikeja', residentialAddress: 'Synthetic Lagos address', currentCity: 'Lagos',
      applicantPhoneCountryIso: 'NG', applicantPhoneNational: '8030000000', primaryIdType: stage2IdTypeOptions[0], primaryIdNumber: 'SYNTHETIC-ONLY',
      primaryIdIssuingAuthority: 'Synthetic issuer', emergencyContactName: 'Synthetic Contact',
      emergencyContactRelationship: 'Sibling', emergencyContactPhoneCountryIso: 'NG', emergencyContactPhoneNational: '8030000001',
      signatureName, ...checked('declarationAccuracy', 'identityProcessingConsent', 'signatureConsent'),
    };
    const currentIdentity = () => prisma.stageSubmission.findFirstOrThrow({
      where: { stage: { applicationId: application.id, stageOrder: 2 } }, orderBy: { version: 'desc' },
      include: { documents: true, signature: true, decisions: true },
    });
    await expectRedirect(submitStage2(form({ ...identityValues, primaryIdDocument: file })), 'stage2_submitted');
    const original = await currentIdentity();
    const correction = { applicationDbId: application.id, action: 'correction', expectedSubmissionId: original.id,
      notes: 'Private reviewer detail', candidateInstructions: 'Please correct your city and replace the ID document.' };
    await expectRedirect(adminStage2Action(form({ ...correction, candidateInstructions: '   ' })), 'error=stage2_correction_validation');
    await expectRedirect(adminStage2Action(form(correction)), 'success=stage2_correction');
    await expectRedirect(adminStage2Action(form(correction)), 'success=decision_already_recorded');
    const decision = (await currentIdentity()).decisions;
    expect(decision).toMatchObject([{ action: 'Correction Requested', notes: correction.notes, adminEmail: hr.email,
      reviewedSubmissionId: original.id, candidateFacingNote: correction.candidateInstructions, createdAt: expect.any(Date) }]);
    const correctionNotices = await prisma.hrEmailOutbox.findMany({ where: {
      organizationId: org.id, recipient: email, template: 'stage-2-correction-requested',
    } });
    expect(correctionNotices).toHaveLength(1);
    const notice = correctionNotices[0];
    expect(notice.payload).toMatchObject({ applicationId: application.id, submissionId: original.id });
    expect(JSON.stringify(notice.payload)).not.toMatch(/Private reviewer|correct your city|SYNTHETIC-ONLY/);
    const sendCorrection = vi.fn().mockResolvedValueOnce({ provider: 'resend', status: 'failed', invoked: true, retryable: true })
      .mockResolvedValueOnce({ provider: 'resend', status: 'uncertain', invoked: true });
    let clock = Date.now() + 1000;
    const dispatcher = createQueueDispatcher({
      client: prisma, render: (template, data) => hrEmailContent(template, data, 'https://careers.example.test'), policy: () => ({ decision: 'ALLOW', reasonCode: 'synthetic' }),
      send: sendCorrection, providerConfigured: () => true, now: () => new Date(clock),
    });
    expect((await dispatcher.processItem(notice.id, org.id)).failed).toBe(1);
    await dispatcher.processItem(notice.id, org.id);
    expect(sendCorrection).toHaveBeenCalledTimes(1);
    clock += 6 * 60_000;
    expect((await dispatcher.processItem(notice.id, org.id)).held).toBe(1);
    clock += 60 * 60_000;
    await dispatcher.processItem(notice.id, org.id);
    expect(sendCorrection).toHaveBeenCalledTimes(2);
    expect(await prisma.hrEmailOutbox.findUnique({ where: { id: notice.id } })).toMatchObject({
      status: 'HELD', holdReason: 'PROVIDER_OUTCOME_UNCERTAIN', attemptCount: 2,
    });
    const scopedHistory = await loadStageNoticeHistory(prisma, { applicationId: application.id, organizationId: org.id });
    expect(scopedHistory).toEqual([{ id: notice.id, title: 'Stage 2 correction', createdAt: notice.createdAt,
      outcome: 'Delivery uncertain · held for reconciliation' }]);
    expect(await loadStageNoticeHistory(prisma, { applicationId: application.id, organizationId: 'other-organization' })).toEqual([]);
    const portalHtml = renderToStaticMarkup(await Portal({ searchParams: Promise.resolve({ stage: '2' }) }));
    expect(portalHtml).toContain(correction.candidateInstructions);
    expect(portalHtml).toContain(identityValues.residentialAddress);
    expect(portalHtml).not.toContain(correction.notes);
    expect(portalHtml).not.toContain(identityValues.primaryIdNumber);
    // A second authenticated candidate must see neither this request nor a
    // resubmission form after an actual rejection of their separate case.
    const session = request.cookies.get(CANDIDATE_SESSION_COOKIE)!;
    const other = { applicationId: 'synthetic-' + run, email: 'other-' + run + '@example.test' };
    const rejectedCase = await prisma.jobApplication.create({ data: {
      hrOrganization: { connect: { id: org.id } }, vacancyId: vacancy.id, applicationId: other.applicationId, roleAppliedFor: 'Synthetic',
      status: 'Candidate Information Required', currentStageOrder: 2, recruitmentStatus: 'UNDER_REVIEW',
      applicant: { create: { fullName: 'Synthetic other candidate', email: other.email } },
      stages: { create: [
        { stageOrder: 1, stageKey: 'initial-application', title: 'Application', status: 'Approved' },
        { stageOrder: 2, stageKey: 'candidate-information', title: 'Identity', status: 'Under Review',
          submissions: { create: { version: 1, status: 'Under Review', payload: {} } } },
      ] },
    } });
    const otherSubmission = await prisma.stageSubmission.findFirstOrThrow({
      where: { stage: { applicationId: rejectedCase.id, stageOrder: 2 } },
    });
    await expectRedirect(adminStage2Action(form({ applicationDbId: rejectedCase.id, action: 'reject',
      expectedSubmissionId: otherSubmission.id })), 'success=stage2_rejected');
    await expectRedirect(requestAccessCode(form(other)), '/track');
    const otherCode = mail.messages.find(message => message.to === other.email && message.template === 'access-code')?.body.match(/\b\d{6}\b/)?.[0];
    await expectRedirect(verifyAccessCode(form({ ...other, code: otherCode! })), '/track/portal');
    const rejectedHtml = renderToStaticMarkup(await Portal({ searchParams: Promise.resolve({ stage: '2' }) }));
    expect(rejectedHtml).toContain('Stage 2 is Rejected.');
    expect(rejectedHtml).not.toContain(correction.candidateInstructions);
    expect(rejectedHtml).not.toContain('Submit Stage 2');
    await expectRedirect(submitStage2(form({ ...identityValues, email: other.email, primaryIdDocument: file,
      expectedCorrectionSubmissionId: original.id })), 'error=stage2_not_open');
    expect(await prisma.stageSubmission.count({ where: { stageId: otherSubmission.stageId } })).toBe(1);
    request.cookies.set(CANDIDATE_SESSION_COOKIE, session);

    const corrections = { ...identityValues, currentCity: 'Ikeja', expectedCorrectionSubmissionId: original.id };
    await expect(submitStage2(form({ ...corrections, reusePrimaryIdDocument: 'on' })))
      .resolves.toMatchObject({ fieldErrors: { primaryIdDocument: expect.any(String) } });
    await expect(submitStage2(form({ ...corrections, primaryIdDocument: file, signatureConsent: '', declarationAccuracy: '' })))
      .resolves.toMatchObject({ fieldErrors: { signatureConsent: expect.any(String), declarationAccuracy: expect.any(String) } });
    expect((await currentIdentity()).id).toBe(original.id);
    await expectRedirect(submitStage2(form({ ...corrections, primaryIdDocument: file })), 'stage2_submitted');
    await expectRedirect(adminStage2Action(form({ ...correction, action: 'reject' })), 'error=stage_submission_changed');
    const replacement = await currentIdentity();
    expect(replacement.version).toBe(2);
    expect(replacement.documents[0].uploadedDocumentId).not.toBe(original.documents[0].uploadedDocumentId);
    expect(replacement.signature?.id).not.toBe(original.signature?.id);
    expect(replacement.payload).toMatchObject({ currentCity: 'Ikeja' });
    const identityDocument = await prisma.applicantDocument.findFirstOrThrow({ where: { submissionId: replacement.id }, include: { uploadedDocument: true } });
    const identityStored = identityDocument.uploadedDocument!;
    const identityScanEvent = (document: typeof identityStored) => ({ id: `event-${crypto.randomUUID()}`, account: '123456789012', region: 'us-east-2', source: 'aws.guardduty',
      'detail-type': 'GuardDuty Malware Protection Object Scan Result', detail: { schemaVersion: '1.0', scanStatus: 'COMPLETED',
        resourceType: 'S3_OBJECT', s3ObjectDetails: { bucketName: document.storageBucket, objectKey: document.storageKey,
          versionId: document.storageVersionId, eTag: document.storageEtag }, scanResultDetails: { scanResultStatus: 'NO_THREATS_FOUND' } } });
    const identityScan = await scanDocument(new Request('http://localhost/api/internal/hr/document-scan', { method: 'POST',
      headers: { authorization: `Bearer ${scannerSecret}`, 'content-type': 'application/json' }, body: JSON.stringify(identityScanEvent(identityStored)) }));
    expect(identityScan.status).toBe(200);
    await expectRedirect(adminStage2Action(form({ ...correction, expectedSubmissionId: replacement.id,
      candidateInstructions: 'Please update the emergency contact.' })), 'success=stage2_correction');
    await expectRedirect(submitStage2(form({ ...corrections, reusePrimaryIdDocument: 'on' })), 'error=stage2_correction_changed');
    await expectRedirect(submitStage2(form({ ...corrections, emergencyContactName: 'Updated contact',
      expectedCorrectionSubmissionId: replacement.id, reusePrimaryIdDocument: 'on' })), 'stage2_submitted');
    const identitySubmission = await currentIdentity();
    expect(identitySubmission.version).toBe(3);
    expect(identitySubmission.documents[0].uploadedDocumentId).toBe(identityStored.id);
    expect(identitySubmission.documents[0].id).not.toBe(identityDocument.id);
    expect(await prisma.stageSubmission.findUnique({ where: { id: original.id }, include: { signature: true, documents: true } }))
      .toMatchObject({ payload: { currentCity: 'Lagos' }, signature: original.signature, documents: original.documents });
    await expectRedirect(adminStage2Action(form({ applicationDbId: application.id, action: 'approve', expectedSubmissionId: identitySubmission.id })), 'error=stage2_identity_required');
    const identityInspection = await readDocument(new NextRequest(`http://localhost/document?identityInspectionSubmissionId=${identitySubmission.id}`), {
      params: Promise.resolve({ applicationId: application.id, documentId: identityStored.id }),
    });
    expect(identityInspection.status).toBe(200);
    await expectRedirect(adminStage2IdentityVerificationAction(form({ applicationDbId: application.id,
      expectedSubmissionId: identitySubmission.id, uploadedDocumentId: identityStored.id, decision: 'VERIFIED',
      noExpiry: 'on', qualifiedReviewer: 'on', reason: 'Synthetic fixture only; no real identity or eligibility is asserted.' })), 'success=stage2_identity_verified');
    await approveStage(2, adminStage2Action);
    expect(mail.messages.some(message => message.template === 'stage-3-unlocked')).toBe(false);
    expect(await prisma.hrEmailOutbox.count({ where: { organizationId: org.id, recipient: email, template: 'stage-3-unlocked' } })).toBe(0);
    expect(await prisma.hiringStage.findFirst({ where: { id: identitySubmission.stageId } })).toMatchObject({ status: 'Approved' });
    const stage3Portal = async () => renderToStaticMarkup(await Portal({ searchParams: Promise.resolve({ stage: '3' }) }));
    expect(await stage3Portal()).toContain('Your screening information is being prepared.');
    expect(await prisma.applicantDocument.count({ where: { submissionId: identitySubmission.id } })).toBe(1);
    const initialNotice = { organizationId: org.id, idempotencyKey: `stage-3-released:${application.id}` };
    expect(await prisma.hrEmailOutbox.count({ where: initialNotice })).toBe(0);
    const messagesBeforeDraft = mail.messages.length;
    const screeningDraft = await adminStage3InstructionAction({ status: 'idle' }, form({
      action: 'save', applicationDbId: application.id, screeningType: 'Assessment', title: 'Synthetic assessment',
      instructions: 'Confirm receipt of these synthetic instructions.', requiresCandidateResponse: 'on',
    }));
    expect(screeningDraft).toMatchObject({ status: 'success', draft: { version: 1 } });
    expect(await prisma.hrEmailOutbox.count({ where: initialNotice })).toBe(0);
    expect(mail.messages.length).toBe(messagesBeforeDraft);
    const beforeRelease = await stage3Portal();
    expect(beforeRelease).toContain('Your screening information is being prepared');
    expect(beforeRelease).not.toContain(screeningDraft.draft!.instructions.instructions);
    expect(beforeRelease).not.toContain(screeningDraft.draft!.revision);
    await expectRedirect(submitStage3(form({ declarationAccuracy: 'on' })), 'stage3_not_released');
    const releaseScreening = () => adminStage3InstructionAction({ status: 'idle' }, form({
      action: 'release', applicationDbId: application.id, expectedDraftRevision: screeningDraft.draft!.revision,
      instructions: 'This unsaved edit must never be published.',
    }));
    await expect(releaseScreening()).resolves.toMatchObject({ status: 'success' });
    await expect(releaseScreening()).resolves.toMatchObject({ status: 'error' });
    expect(await prisma.hrEmailOutbox.count({ where: { ...initialNotice, template: 'stage-2-approved-stage-3-available' } })).toBe(1);
    expect(mail.messages.length).toBe(messagesBeforeDraft);
    const published = await prisma.hiringStage.findFirstOrThrow({ where: { applicationId: application.id, stageOrder: 3 } });
    expect(published.metadata).toMatchObject({ instructions: 'Confirm receipt of these synthetic instructions.' });
    expect(await stage3Portal()).toContain('Confirm receipt of these synthetic instructions.');
    await expectRedirect(submitStage3(form({ availability: 'Available for the synthetic assessment.', declarationAccuracy: 'on' })), 'stage3_submitted');
    await approveStage(3, adminStage3Action);

    const startDate = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const beforeOffer = await prisma.jobApplication.findUniqueOrThrow({ where: { id: application.id } });
    const { offer, version } = await transact(tx => createOffer(tx, {
      ...actor, applicationId: application.id, expectedApplicationVersion: beforeOffer.version, positionTitle: jobPosition.name,
      employerName: org.name, workplaceCountry: 'NG', timezone: 'Africa/Lagos', location: 'Remote in Nigeria', employmentType: 'FULL_TIME',
      salary: '100000', currency: 'NGN', payFrequency: 'MONTHLY', workMode: 'REMOTE', start: { kind: 'DATE_ONLY', date: startDate },
      contractType: 'PERMANENT', expiresAt: new Date(Date.now() + 7 * 86_400_000),
    }));
    expect(version).toMatchObject({ startLocalDate: startDate, startKind: "DATE_ONLY", startDate: null,
      organizationId: org.id, departmentId: department.id, departmentNameSnapshot: department.name,
      jobPositionId: jobPosition.id, jobPositionNameSnapshot: jobPosition.name, positionTitle: jobPosition.name });
    const offerActor = { ...actor, offerId: offer.id };
    await transact(tx => submitOfferForApproval(tx, { ...offerActor, reason, expectedVersion: offer.version }));
    await expect(transact(tx => approveOffer(tx, offerActor))).rejects.toThrow('Enter a reason for the primary administrator decision.');
    const approved = await transact(tx => approveOffer(tx, { ...offerActor, actorUserId: approver.id }));
    await transact(tx => issueOffer(tx, { ...offerActor, recipient: email, expectedVersion: approved.version }));
    const accept = () => withOfferAcceptanceRetry(() => transact(tx => acceptOffer(tx, {
      organizationId: org.id, offerId: offer.id, applicantId: application.applicantId, offerVersionId: version.id, method: 'PORTAL',
    })));
    const [first, second] = await Promise.all([accept(), accept()]);
    expect(first.id).toBe(second.id);
    const draftResult = await saveStage5DraftFormAction({ status: 'idle' }, form({
      applicationDbId: application.id, title: 'Synthetic agreement', version: '1',
      roleOffered: version.positionTitle, startDate, workMode: 'REMOTE', compensationSalary: '100000 NGN',
      agreementText: 'Synthetic agreement text for the integration test only.', workingHours: 'Synthetic schedule',
      dutiesAndResponsibilities: 'Synthetic responsibilities', confidentialityAndDataProtection: 'Synthetic confidentiality',
      equipmentAndSystemAccess: 'Synthetic equipment',
    }));
    expect(draftResult, JSON.stringify(draftResult)).toMatchObject({ status: 'saved' });
    const savedDraft = await prisma.employmentAgreement.findUniqueOrThrow({ where: { applicationId: application.id } });
    await expectRedirect(adminStage5AgreementAction(form({
      applicationDbId: application.id, action: 'release', expectedAgreementRevision: savedDraft.updatedAt.toISOString(),
      expectedDraftVersion: String(savedDraft.draftVersion), expectedDraftDigest: savedDraft.draftDigest!,
      agreementText: 'An unsaved browser edit must not replace the persisted draft.',
    })), 'stage5_released');
    const agreement = await prisma.employmentAgreement.findUniqueOrThrow({ where: { applicationId: application.id } });
    await expectRedirect(submitStage5(form({
      expectedAgreementRevisionId: agreement.activeRevisionId!, signatureName,
      ...checked('agreementRead', 'understanding', 'onboardingStillRequired', 'accuracy', 'electronicSignatureConsent'),
    })), 'stage5_submitted');
    const signedAgreement = await approveStage(5, adminStage5Action);
    expect(signedAgreement.agreementRevisionId).toBe(agreement.activeRevisionId);

    const phone = '08030000000';
    const onboardingAnswers = {
      fullLegalName: signatureName, dateOfBirth: '1995-01-02', residentialAddress: 'Synthetic Lagos address',
      currentCity: 'Lagos', stateOfResidence: 'Lagos', nationality: 'Nigerian', phoneNumber: phone, email,
      confirmedStartDate: startDate, workModeReadiness: 'Ready', equipmentNeeds: 'None', internetPowerReadiness: 'Ready',
      availabilityForOrientation: 'Ready', nextOfKinName: 'Synthetic Contact', nextOfKinRelationship: 'Sibling',
      nextOfKinPhone: phone, emergencyContactName: 'Synthetic Contact', emergencyContactRelationship: 'Sibling',
      emergencyContactPhone: phone,
      signatureName, ...checked('declarationAccuracy', 'employmentAdministrationConsent',
        'finalApprovalAcknowledgement', 'changeNotificationAgreement', 'electronicSignatureConsent'),
    };
    await expect(submitStage6(form({ ...onboardingAnswers, employmentEligibilityDocument: file }))).resolves.toMatchObject({
      fieldErrors: { employmentEligibilityDocument: expect.stringContaining('HR has not requested employment eligibility evidence') },
    });
    expect(await prisma.stageSubmission.count({ where: { stage: { applicationId: application.id, stageOrder: 6 } } })).toBe(0);
    await expectRedirect(submitStage6(form(onboardingAnswers)), 'stage6_submitted');
    const scopedCase = { organizationId: org.id, applicationId: application.id };
    const handover = await prisma.hrRecruitmentHandover.findFirstOrThrow({ where: scopedCase });
    const onboarding = await prisma.stageSubmission.findFirstOrThrow({
      where: { stage: { applicationId: application.id, stageOrder: 6 } },
      include: { stage: true, signature: true, documents: true },
    });
    expect(onboarding).toMatchObject({ stage: { status: 'Under Review' }, signature: { confirmed: true }, documents: [] });
    const nextStage = () => prisma.hiringStage.findFirstOrThrow({ where: { applicationId: application.id, stageOrder: 7 } });
    const requirement = async (key: string) => {
      const definition = await prisma.hrRecruitmentRequirementDefinition.findFirstOrThrow({ where: { organizationId: org.id, key, active: true } });
      return prisma.hrRecruitmentRequirement.findFirstOrThrow({ where: { handoverId: handover.id, definitionId: definition.id } });
    };
    const identity = await requirement('IDENTITY');
    const identityEvent = await prisma.hrAuditEvent.findFirstOrThrow({
      where: { organizationId: org.id, entityId: application.id, action: 'hr.recruitment.stage2_identity_verification_decided' },
    });
    expect(identity).toMatchObject({ status: 'VERIFIED', evaluatedById: hr.id,
      evidence: { verificationEventId: identityEvent.id, stageSubmissionId: identitySubmission.id } });
    const identityProof = identityEvent.newValues as { inspectionEventId: string };
    expect(identityProof.inspectionEventId).toEqual(expect.any(String));
    const eligibility = await requirement('RIGHT_TO_WORK');
    expect(eligibility).toMatchObject({ status: 'NOT_STARTED', evaluatedById: null });
    const evidenceDecisions = { organizationId: org.id, requirementId: eligibility.id };
    expect(await prisma.hrRecruitmentEvidenceDecision.count({ where: evidenceDecisions })).toBe(0);
    expect(await prisma.hrRecruitmentDocumentReview.count({ where: { handoverId: handover.id } })).toBe(0);
    const verifyHandover = () => transact(tx => requireApplicationHandoverVerification(tx, scopedCase));
    const missingEligibility = await verifyHandover().catch((error: unknown) => error);
    expect(missingEligibility).toBeInstanceOf(HandoverEvidenceBlocked);
    expect(missingEligibility).toMatchObject({ message: 'A mandatory eligibility requirement is unresolved or expired.' });
    const approveOnboarding = form({ applicationDbId: application.id, action: 'approve', expectedSubmissionId: onboarding.id });
    await expectRedirect(adminStage6Action(approveOnboarding), `${application.id}?error=stage6_verification_required`);
    expect(await prisma.hiringStage.findUniqueOrThrow({ where: { id: onboarding.stageId } })).toMatchObject({ status: 'Under Review' });
    expect(await prisma.stageApproval.count({ where: { stageId: onboarding.stageId } })).toBe(0);
    expect(await nextStage()).toMatchObject({ status: 'Locked' });
    const acknowledgements = form({
      signatureName, ...checked('privacyAcknowledgement', 'policyAcknowledgement', 'confidentialityAcknowledgement',
        'systemAccessAcknowledgement', 'communicationAcknowledgement', 'finalDeclaration',
        'finalHrApprovalUnderstanding', 'electronicSignatureConsent'),
    });
    await expectRedirect(submitStage7(acknowledgements), 'error=stage7_stage6_required');
    const readiness = await transact(tx => evaluateFinalHiringReadiness(tx, scopedCase));
    expect(readiness.status).toBe('BLOCKED');
    expect(readiness.requirements).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'identity', status: 'SATISFIED' }),
      expect.objectContaining({ key: 'right_to_work', status: 'BLOCKED' }),
    ]));
    await expect(transact(tx => finalHiringSnapshot(tx, scopedCase))).rejects.toMatchObject({ name: 'FinalHiringBlocked' });

    const candidateSession = request.cookies.get(CANDIDATE_SESSION_COOKIE)!;
    expect(candidateSession).toEqual(expect.any(String));
    const upload = form({ eligibilityDocument: file });
    request.cookies.delete(CANDIDATE_SESSION_COOKIE);
    await expectRedirect(submitHistoricalEligibilityEvidence(upload), '/track?verified=0');
    request.cookies.set(CANDIDATE_SESSION_COOKIE, candidateSession);
    await expectRedirect(submitHistoricalEligibilityEvidence(upload), 'error=eligibility_recovery_not_requested');
    expect(await handoverAction({ status: 'idle' }, form({ operation: 'REQUIREMENT', handoverId: handover.id,
      requirementId: eligibility.id, expectedVersion: String(eligibility.version), to: 'PENDING_SUBMISSION',
      reason: 'Request synthetic evidence for the isolated case only',
      candidateInstructions: 'Upload the requested synthetic right-to-work evidence in the candidate portal.',
    }))).toMatchObject({ status: 'success' });
    const requested = await requirement('RIGHT_TO_WORK');
    expect(requested).toMatchObject({ status: 'PENDING_SUBMISSION', version: eligibility.version + 1 });
    await expectRedirect(submitHistoricalEligibilityEvidence(upload), 'success=eligibility_evidence_submitted');
    const uploaded = await prisma.applicantDocument.findFirstOrThrow({
      where: { submissionId: onboarding.id, uploadedDocument: { kind: 'Stage 6 Employment Eligibility Evidence' } },
      include: { uploadedDocument: true },
    });
    const stored = uploaded.uploadedDocument!;
    const submitted = await requirement('RIGHT_TO_WORK');
    expect(submitted).toMatchObject({ status: 'SUBMITTED', version: requested.version + 1, evaluatedById: null });
    expect(await verifyHandover().catch((error: unknown) => error)).toMatchObject({ message: 'An exact HR document review remains unresolved.' });
    const reviewScope = { handoverId: handover.id, uploadedDocumentId: stored.id, documentVersion: 1, reviewScope: 'HR' };
    expect(await prisma.hrRecruitmentDocumentReview.findFirstOrThrow({ where: reviewScope })).toMatchObject({ status: 'PENDING' });
    const reviewerAction = (input: Record<string, string>) => handoverAction({ status: 'idle' }, form({
      handoverId: handover.id, uploadedDocumentId: stored.id, documentVersion: '1', ...input,
    }));
    const inspect = { operation: 'INSPECT', confirmation: 'on' };
    expect(await reviewerAction(inspect)).toMatchObject({ status: 'error' });
    expect((await scanDocument(new Request('http://localhost/api/internal/hr/document-scan', { method: 'POST',
      headers: { authorization: `Bearer ${scannerSecret}`, 'content-type': 'application/json' },
      body: JSON.stringify(identityScanEvent(stored)),
    }))).status).toBe(200);
    expect((await readDocument(new NextRequest(`http://localhost/document?inspectionHandoverId=${handover.id}&documentVersion=1`), {
      params: Promise.resolve({ applicationId: application.id, documentId: stored.id }),
    })).status).toBe(200);
    expect(await reviewerAction(inspect)).toMatchObject({ status: 'success' });
    expect(await reviewerAction({ operation: 'DOCUMENT', decision: 'VERIFIED' })).toMatchObject({ status: 'success' });
    const review = await prisma.hrRecruitmentDocumentReview.findFirstOrThrow({ where: reviewScope });
    expect(review).toMatchObject({ status: 'VERIFIED', reviewedById: hr.id, inspectionId: expect.any(String) });
    const verification = { operation: 'REQUIREMENT', requirementId: eligibility.id, expectedVersion: String(submitted.version),
      to: 'VERIFIED', documentReviewId: review.id, reason: 'Synthetic evidence for the isolated case only' };
    expect(await reviewerAction(verification)).toMatchObject({ status: 'error', message: expect.stringContaining('confirm your qualification') });
    expect(await prisma.hrRecruitmentEvidenceDecision.count({ where: evidenceDecisions })).toBe(0);
    expect(await requirement('RIGHT_TO_WORK')).toMatchObject({ status: 'SUBMITTED', version: submitted.version });
    expect(await reviewerAction({ ...verification, qualifiedReviewer: 'on' })).toMatchObject({ status: 'success' });
    const verified = await requirement('RIGHT_TO_WORK');
    expect(verified).toMatchObject({ status: 'VERIFIED', version: submitted.version + 1, evaluatedById: hr.id });
    const evidenceDecision = await prisma.hrRecruitmentEvidenceDecision.findFirstOrThrow({
      where: { ...evidenceDecisions, requirementVersion: verified.version },
    });
    expect(evidenceDecision).toMatchObject({ actorUserId: hr.id, inspectionId: review.inspectionId });
    expect(await prisma.hrRecruitmentDocumentInspection.findUniqueOrThrow({ where: { id: review.inspectionId! } })).toMatchObject({
      organizationId: org.id, handoverId: handover.id, uploadedDocumentId: stored.id, documentVersion: 1, actorUserId: hr.id,
      confirmedAt: expect.any(Date), storageVersionId: stored.storageVersionId, checksum: stored.checksum,
    });
    expect(await verifyHandover()).toEqual({
      decisionIds: [identityEvent.id, evidenceDecision.id],
      inspectionIds: [identityProof.inspectionEventId, review.inspectionId].sort(),
    });
    await expectRedirect(adminStage6Action(approveOnboarding), 'success=stage6_approved');
    expect(await prisma.hiringStage.findUniqueOrThrow({ where: { id: onboarding.stageId } })).toMatchObject({ status: 'Approved' });
    expect(await nextStage()).toMatchObject({ status: 'Available' });
    await expectRedirect(submitStage7(acknowledgements), 'stage7_submitted');
    await approveStage(7, adminStage7Action);

    const final = form({ applicationDbId: application.id, action: 'finalize', expectedSubmissionId: '', ...checked(...stage8ChecklistKeys) });
    await prisma.hrUserRole.update({ where: { id: reviewerRole.id }, data: { revokedAt: new Date() } });
    await expectRedirect(adminStage8Action(final), '/hr/login');
    await prisma.hrUserRole.update({ where: { id: reviewerRole.id }, data: { revokedAt: null } });
    await expectRedirect(adminStage8Action(final), 'error=stage_submission_changed');
    expect(await prisma.hrEmployee.count({ where: { recruitmentApplicationId: application.id } })).toBe(0);
    const snapshot = await transact(tx => finalHiringSnapshot(tx, scopedCase));
    final.set('expectedHiringEvidenceDigest', snapshot.evidenceDigest);
    await prisma.hrVacancy.update({ where: { id: vacancy.id }, data: { responsibleHrUserId: approver.id } });
    await createHrSession(approver.id);
    await expectRedirect(adminStage8Action(final), 'error=');
    request.cookies.set(HR_SESSION_COOKIE, primaryLoginSession);
    await expectRedirect(adminStage8Action(final), 'stage8_finalized');
    await expectRedirect(adminStage8Action(final), 'already_approved');
    const employee = await prisma.hrEmployee.findUniqueOrThrow({ where: { recruitmentApplicationId: application.id } });
    expect(employee).toMatchObject({ employmentStatus: 'PRE_HIRE', departmentId: department.id, jobPositionId: jobPosition.id });
    const conversion = await prisma.hrPreHireConversion.findUniqueOrThrow({ where: { employeeId: employee.id }, include: { finalHrApproval: true } });
    expect(conversion).toMatchObject({ finalHrApproval: { kind: 'PRIMARY', actorUserId: hr.id } });
    expect(await prisma.hrVacancy.findUniqueOrThrow({ where: { id: vacancy.id } })).toMatchObject({ filledOpenings: 1 });
    const companyEmail = `synthetic-employee-${run}@zentricanalytics.com`;
    await prisma.hrRole.upsert({ where: { organizationId_key: { organizationId: org.id, key: 'EMPLOYEE' } },
      update: {}, create: { organizationId: org.id, key: 'EMPLOYEE', name: 'Synthetic employee role' } });
    const deliveries: { to: string[]; text: string }[] = [];
    for (const [key, value] of Object.entries({
      RENDER: 'true', RENDER_SERVICE_ID: 'srv-d8s6ovvavr4c73fctksg', RENDER_SERVICE_TYPE: 'web',
      RENDER_GIT_REPO_SLUG: 'Zentric-Analytics/Zentricanalytics.com', RENDER_GIT_BRANCH: 'dev',
      IS_PULL_REQUEST: 'false', APP_ENV: 'staging', APPLICATION_BASE_URL: 'https://staging.zentricanalytics.com',
      EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 'synthetic-never-sent', STAGING_RECRUITMENT_EMAIL_ENABLED: 'false',
      STAGING_EMAIL_RECIPIENT_ALLOWLIST: JSON.stringify([email, companyEmail]), HR_WORKERS_ENABLED: 'false',
    })) vi.stubEnv(key, value);
    vi.stubGlobal('fetch', vi.fn((url: string, options: RequestInit) => {
      expect(url).toBe('https://api.resend.com/emails');
      const message = JSON.parse(String(options.body)) as { to: string[]; text: string };
      expect([[email], [companyEmail]]).toContainEqual(message.to);
      deliveries.push(message);
      return Promise.resolve(Response.json({ id: `synthetic-delivery-${deliveries.length}` }));
    }));
    const mailbox = form({ applicationId: application.id, employeeId: employee.id, companyEmail,
      setupMode: 'provider', loginUrl: 'https://mail.example.test/login', secureSetupLink: 'https://mail.example.test/setup',
      instructions: 'Synthetic mailbox instructions for this test.' });
    // The deployed action categorizes the service error as instruction feedback.
    // Verify that missing ownership proof blocks the write and the outbox.
    await expectRedirect(sendCompanyMailboxSetupAction(mailbox), 'mailboxSetup=instruction');
    expect(await prisma.hrEmployee.findUniqueOrThrow({ where: { id: employee.id } })).toMatchObject({
      companyEmail: null, mailboxSetupRevision: 0,
    });
    expect(await prisma.hrEmailOutbox.count({ where: { organizationId: org.id, recipient: email, template: 'hr-mailbox-welcome' } })).toBe(0);
    expect(deliveries).toHaveLength(0);
    await expectRedirect(requestPersonalEmailVerificationAction(form({ applicationId: application.id })), 'emailVerification=sent');
    expect(deliveries).toHaveLength(1);
    const challenge = deliveries[0].text.match(/\/employee-email-verification\/([A-Za-z0-9_-]+) and enter code (\d{6})/);
    expect(challenge).not.toBeNull();
    const verifyState = { message: '', verified: false };
    const wrongCode = challenge![2] === '000000' ? '000001' : '000000';
    expect(await verifyEmployeePersonalEmailAction(verifyState, form({ token: challenge![1], code: wrongCode }))).toMatchObject({ verified: false });
    expect(await verifyEmployeePersonalEmailAction(verifyState, form({ token: challenge![1], code: challenge![2] }))).toMatchObject({ verified: true });
    await expectRedirect(sendCompanyMailboxSetupAction(mailbox), 'mailboxSetup=queued');
    const queuedSetup = await prisma.hrEmailOutbox.findFirstOrThrow({ where: { organizationId: org.id, recipient: email,
      template: 'hr-mailbox-welcome', idempotencyKey: { startsWith: `hr-mailbox-welcome:${employee.id}:1:` } } });
    expect(queuedSetup).toMatchObject({ status: 'PROVIDER_ACCEPTED', payload: { employeeId: employee.id, setupRevision: 1, deliveryMode: 'provider' } });
    await expect(createLinkedEmployeeInvitation({ ...actor, employeeId: employee.id })).rejects.toThrow('Confirm access to the current company mailbox');
    await confirmCompanyMailboxAccessAction(form({ applicationId: application.id, employeeId: employee.id, confirmed: 'yes' }));
    expect(await prisma.hrEmployee.findUniqueOrThrow({ where: { id: employee.id } })).toMatchObject({
      companyEmail, companyEmailStatus: 'ACTIVE', mailboxVerifiedEmail: companyEmail, mailboxVerifiedById: hr.id,
    });
    const issued = await createLinkedEmployeeInvitation({ ...actor, employeeId: employee.id });
    const outbound = await prisma.hrEmailOutbox.findFirstOrThrow({ where: { invitationId: issued.invitationId } });
    if (outbound.status === 'PENDING') await processHrOutboxItem(outbound.id, new Date(), org.id);
    const acceptedDelivery = await prisma.hrEmailOutbox.findUniqueOrThrow({ where: { id: outbound.id } });
    expect(acceptedDelivery).toMatchObject({ recipient: companyEmail, status: 'PROVIDER_ACCEPTED', providerMessageId: 'synthetic-delivery-3' });
    expect(deliveries).toHaveLength(3);
    const rawToken = new URL(deliveries[2].text.match(/https:\/\/[^\s]+\/redeem#token=[^\s]+/)![0])
      .hash.slice('#token='.length);
    vi.unstubAllEnvs();
    vi.stubEnv('OBJECT_STORAGE_PROVIDER', 'aws-s3');
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected external network access'); }));
    const password = 'Synthetic employee password only';
    const invite = form({ password, confirmPassword: password });
    const primarySession = request.cookies.get(HR_SESSION_COOKIE)!;
    request.cookies.set('za_hr_invitation', rawToken);
    await prisma.hrUser.update({ where: { id: issued.userId }, data: { email: `different-${run}@example.test` } });
    await expectRedirect(acceptInvitationAction(invite), '/hr/invitation?error=invalid');
    await prisma.hrUser.update({ where: { id: issued.userId }, data: { email: companyEmail } });
    await expectRedirect(acceptInvitationAction(invite), '/hr/security?onboarding=invitation');
    const account = await prisma.hrUser.findUniqueOrThrow({ where: { id: issued.userId } });
    expect(account).toMatchObject({ email: companyEmail, status: 'ACTIVE', mfaEnabled: false });
    expect(account.emailVerifiedAt).toBeInstanceOf(Date);
    request.cookies.set('za_hr_invitation', rawToken);
    await expectRedirect(acceptInvitationAction(invite), '/hr/invitation?error=invalid');
    request.cookies.delete('za_hr_invitation');
    const employeeTotp = unsealHrCredential(account.mfaSecretEncrypted!);
    await expectRedirect(enableMfaAction(form({ code: totpCode(employeeTotp, Date.now() - 30_000) })), '/hr');
    expect(await getAuthenticatedHrUser()).toBeNull();
    expect(await getAuthenticatedHrUser({ allowEmployeePreparation: true })).toMatchObject({ accessMode: 'preparation' });
    request.cookies.set(HR_SESSION_COOKIE, primarySession);
    await expectRedirect(activateLinkedEmployeeAction(form({ applicationId: application.id })), 'activation=ACTIVATED');
    await expectRedirect(activateLinkedEmployeeAction(form({ applicationId: application.id })), 'activation=ALREADY_ACTIVE');
    request.cookies.delete(HR_SESSION_COOKIE);
    await expectRedirect(hrLoginAction(form({ email: companyEmail, password })), '/hr/login/authenticator');
    await expectRedirect(hrMfaAction(form({ code: totpCode(employeeTotp) })), '/hr');
    expect(await getAuthenticatedHrUser()).toMatchObject({ roles: ['EMPLOYEE'], user: { id: issued.userId } });
    expect(renderToStaticMarkup(await EmployeeDashboard())).toContain('My HR dashboard');
    expect(renderToStaticMarkup(await EmployeeProfilePage())).toContain(`${startDate} (Africa/Lagos, date only)`);
    const employeeSession = request.cookies.get(HR_SESSION_COOKIE)!;
    request.cookies.set(HR_SESSION_COOKIE, primarySession);
    const hrRole = await prisma.hrRole.upsert({ where: { organizationId_key: { organizationId: org.id, key: 'HR_ADMIN' } },
      update: {}, create: { organizationId: org.id, key: 'HR_ADMIN', name: 'Synthetic HR role' } });
    const roleForm = form({ userId: approver.id, role: hrRole.key });
    await assignHrRoleAction(roleForm);
    const assignmentWhere = { userId_roleId: { userId: approver.id, roleId: hrRole.id } };
    expect(await prisma.hrUserRole.findUniqueOrThrow({ where: assignmentWhere })).toMatchObject({ revokedAt: null });
    await revokeHrRoleAction(roleForm);
    expect((await prisma.hrUserRole.findUniqueOrThrow({ where: assignmentWhere })).revokedAt).toBeInstanceOf(Date);
    await endEmploymentAction(form({ employeeId: employee.id, reason: 'Synthetic employment end and access revocation' }));
    request.cookies.set(HR_SESSION_COOKIE, employeeSession);
    expect(await getAuthenticatedHrUser()).toBeNull();
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await rm(uploadRoot, { recursive: true, force: true });
  }
}, 30_000);

it('rejects foreign role, permission and employee links while preserving valid same-tenant access', async () => {
  const target = new URL(process.env.DATABASE_URL ?? 'postgresql://missing/missing');
  expect([process.env.APP_ENV, target.hostname, target.port]).toEqual(['test', '127.0.0.1', '55439']);
  expect(['/za_mission_20261130', '/zentric_owner_runtime_archive', '/zentric_purge_acceptance_final', '/zentric_final_release_acceptance_20261214', '/zentric_ui_parity_baseline', '/zentric_ui_parity_candidate']).toContain(target.pathname);
  const run = crypto.randomUUID();
  const a = await prisma.hrOrganization.create({ data: { slug: `tenant-a-${run}`, name: 'Synthetic tenant A' } });
  const b = await prisma.hrOrganization.create({ data: { slug: `tenant-b-${run}`, name: 'Synthetic tenant B' } });
  const user = await prisma.hrUser.create({ data: { organizationId: a.id, email: `synthetic-${run}@example.test`, status: 'ACTIVE', mfaEnabled: true, mfaSecretEncrypted: sealHrCredential(generateTotpSecret()) } });
  const ownRole = await prisma.hrRole.create({ data: { organizationId: a.id, key: 'HR_ADMIN', name: 'Same-tenant role' } });
  const otherRole = await prisma.hrRole.create({ data: { organizationId: b.id, key: 'ADMIN', name: 'Foreign role' } });
  const otherPermission = await prisma.hrPermission.create({ data: { organizationId: b.id, key: 'employee.read_all' } });
  await prisma.hrRolePermission.create({ data: { roleId: ownRole.id, permissionId: otherPermission.id } });
  await prisma.hrUserRole.createMany({ data: [{ userId: user.id, roleId: ownRole.id }, { userId: user.id, roleId: otherRole.id }] });
  const ownEmployee = await prisma.hrEmployee.create({ data: { organizationId: a.id, employeeNumber: 'OWN', legalFirstName: 'Synthetic', lastName: 'Own employee' } });
  const foreignEmployee = await prisma.hrEmployee.create({ data: { organizationId: b.id, employeeNumber: 'FOREIGN', legalFirstName: 'Synthetic', lastName: 'Foreign employee', userId: user.id } });
  await createHrSession(user.id);
  expect(await getAuthenticatedHrUser()).toBeNull();
  expect(await canAccessEmployee(user.id, foreignEmployee.id)).toBe(false);
  await prisma.hrEmployee.update({ where: { id: foreignEmployee.id }, data: { userId: null } });
  const auth = await getAuthenticatedHrUser();
  expect(auth?.roles).toEqual(['HR_ADMIN']);
  expect(auth?.permissions.has('employee.read_all')).toBe(false);
  expect(auth?.user.employee).toBeNull();
  expect(await canAccessEmployee(user.id, ownEmployee.id)).toBe(false);
  expect(await canAccessEmployee(user.id, foreignEmployee.id)).toBe(false);
  const validPermission = await prisma.hrPermission.create({ data: { organizationId: a.id, key: 'employee.read_all' } });
  await prisma.hrRolePermission.create({ data: { roleId: ownRole.id, permissionId: validPermission.id } });
  expect(await canAccessEmployee(user.id, ownEmployee.id)).toBe(true);
  expect(await canAccessEmployee(user.id, foreignEmployee.id)).toBe(false);
});

it('allocates unique public references concurrently across the global uniqueness boundary', async () => {
  const target = new URL(process.env.DATABASE_URL ?? 'postgresql://missing/missing');
  expect([process.env.APP_ENV, target.hostname, target.port]).toEqual(['test', '127.0.0.1', '55439']);
  expect(['/za_mission_20261130', '/zentric_owner_runtime_archive', '/zentric_purge_acceptance_final', '/zentric_final_release_acceptance_20261214', '/zentric_ui_parity_baseline', '/zentric_ui_parity_candidate']).toContain(target.pathname);
  for (const kind of ['APPLICANT', 'APPLICATION', 'VACANCY'] as const) {
    const references = await Promise.all(Array.from({ length: 8 }, () => prisma.$transaction(tx => nextRecruitmentPublicNumber(tx, kind, new Date('2098-01-01T00:00:00Z')), { isolationLevel: 'ReadCommitted' })));
    expect(new Set(references).size).toBe(8);
    expect(references.every(reference => /^(APP|APL|VAC)-2098-\d{6,}$/.test(reference))).toBe(true);
  }
});
