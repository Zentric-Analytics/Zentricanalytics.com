import crypto from 'node:crypto';
import { afterAll, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';

// Only the Next request/cache/navigation adapters are replaced. Sessions,
// authorization, workflow services, audits and persistence remain real.
const request = vi.hoisted(() => ({ cookies: new Map<string, string>(), ip: '127.0.0.1' }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (key: string) => request.cookies.has(key) ? { value: request.cookies.get(key)! } : undefined, set: (key: string, value: string) => { request.cookies.set(key, value); } }),
  headers: async () => new Headers({ 'x-forwarded-for': request.ip }),
}));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw Object.assign(new Error('NEXT_REDIRECT'), { url }); }, forbidden: () => { throw new Error('FORBIDDEN'); } }));

import { prisma } from '../../src/lib/prisma';
import { PDFDocument } from 'pdf-lib';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { submitStage1Application } from '@/app/apply/actions';
import { initialStage1FormState } from '@/app/apply/form-state';
import { requestAccessCode, verifyAccessCode, submitStage2, submitStage3, submitStage5, submitStage6, submitStage7 } from '@/app/track/actions';
import { adminStage1Action, adminStage2Action, adminStage3Action, adminStage3InstructionAction, adminStage5AgreementAction, adminStage5Action, adminStage6Action, adminStage7Action, adminStage8Action } from '@/app/admin/applications/actions';
import { stage2IdTypeOptions, stage8ChecklistKeys } from '@/lib/hiring';
import { createVacancy, transitionVacancy, vacancyInput } from '@/lib/hr/recruitment/vacancies';
import { createOffer, approveOffer, issueOffer, acceptOffer, submitOfferForApproval } from '@/lib/hr/recruitment/offers';
import { requireIndependentCompanyApproval } from '@/lib/hr/recruitment/final-hiring';
import { withOfferAcceptanceRetry } from '@/lib/hr/recruitment/acceptance-retry';
import { createHrSession, getAuthenticatedHrUser } from '@/lib/hr/auth/session';
import { canAccessEmployee } from '@/lib/hr/permissions/authorize';
import { sealHrCredential } from '@/lib/hr/auth/crypto';
import { generateTotpSecret } from '@/lib/hr/auth/totp';
import { createSupervisorAssignmentAction } from '../../src/app/hr/admin/assignments/actions';
import { activeSupervisorForEmployee } from '../../src/lib/hr/supervisors/scope';
import { nextRecruitmentPublicNumber } from '../../src/lib/hr/recruitment/public-number';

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
  expect([process.env.APP_ENV, target.hostname, target.port, target.pathname]).toEqual(['test', '127.0.0.1', '55439', '/za_mission_20261130']);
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
    const hr = await addReviewer('reviewer');
    const approver = await addReviewer('approver');
    const reviewerRole = await prisma.hrUserRole.create({ data: { userId: hr.id, roleId: role.id } });
    await prisma.hrUserRole.create({ data: { userId: approver.id, roleId: role.id } });
    for (const key of ['vacancy.publish', 'application.review', 'offer.create', 'offer.submit', 'offer.approve', 'offer.issue']) {
      const permission = await prisma.hrPermission.upsert({ where: { organizationId_key: { organizationId: org.id, key } }, update: {}, create: { organizationId: org.id, key } });
      await prisma.hrRolePermission.createMany({ data: [{ roleId: role.id, permissionId: permission.id }], skipDuplicates: true });
    }
    const actor = { organizationId: org.id, actorUserId: hr.id };
    const reason = 'Synthetic recruitment review';
    const vacancy = await transact(tx => createVacancy(tx, { ...actor, actorUserId: approver.id, ...vacancyInput.parse({
      title: 'Synthetic software developer', responsibleHrUserId: hr.id, employmentType: 'FULL_TIME', workMode: 'REMOTE', numberOfOpenings: 2,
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
    await createHrSession(hr.id);
    async function approveStage(stageOrder: number, action: (data: FormData) => Promise<void>) {
      const current = await prisma.stageSubmission.findFirstOrThrow({ where: { stage: { applicationId: application.id, stageOrder } }, orderBy: { version: 'desc' } });
      await expectRedirect(action(form({ applicationDbId: application.id, action: 'approve', expectedSubmissionId: current.id })), stageOrder === 1 ? 'success=approved' : 'stage' + stageOrder + '_approved');
      return current;
    }
    await approveStage(1, adminStage1Action);
    await expectRedirect(submitStage2(form({
      fullLegalName: signatureName, email, dateOfBirth: '1995-01-02', gender: 'Prefer not to say', nationality: 'Nigerian',
      stateOfOrigin: 'Lagos', stateOfResidence: 'Lagos', lga: 'Ikeja', residentialAddress: 'Synthetic Lagos address', currentCity: 'Lagos',
      applicantPhoneCountryIso: 'NG', applicantPhoneNational: '8030000000', primaryIdType: stage2IdTypeOptions[0], primaryIdNumber: 'SYNTHETIC-ONLY',
      primaryIdIssuingAuthority: 'Synthetic issuer', primaryIdDocument: file, emergencyContactName: 'Synthetic Contact',
      emergencyContactRelationship: 'Sibling', emergencyContactPhoneCountryIso: 'NG', emergencyContactPhoneNational: '8030000001',
      signatureName, ...checked('declarationAccuracy', 'identityProcessingConsent', 'signatureConsent'),
    })), 'stage2_submitted');
    const identitySubmission = await approveStage(2, adminStage2Action);
    expect(await prisma.applicantDocument.count({ where: { submissionId: identitySubmission.id } })).toBe(1);
    await expect(adminStage3InstructionAction({ status: 'idle', message: '' }, form({
      applicationDbId: application.id, screeningType: 'Assessment', title: 'Synthetic assessment',
      instructions: 'Confirm receipt of these synthetic instructions.', requiresCandidateResponse: 'on',
    }))).resolves.toMatchObject({ status: 'success' });
    await expectRedirect(submitStage3(form({ availability: 'Available for the synthetic assessment.', declarationAccuracy: 'on' })), 'stage3_submitted');
    await approveStage(3, adminStage3Action);

    const beforeOffer = await prisma.jobApplication.findUniqueOrThrow({ where: { id: application.id } });
    const { offer, version } = await transact(tx => createOffer(tx, {
      ...actor, applicationId: application.id, expectedApplicationVersion: beforeOffer.version, positionTitle: vacancy.title,
      employerName: org.name, workplaceCountry: 'NG', timezone: 'Africa/Lagos', location: 'Remote in Nigeria', employmentType: 'FULL_TIME',
      salary: '100000', currency: 'NGN', payFrequency: 'MONTHLY', workMode: 'REMOTE', start: { kind: 'DATE_ONLY', date: '2035-02-20' },
      contractType: 'PERMANENT', expiresAt: new Date(Date.now() + 7 * 86_400_000),
    }));
    expect(version).toMatchObject({ positionId: null, legalEntityId: null, startPolicyId: null });
    const offerActor = { ...actor, offerId: offer.id };
    await transact(tx => submitOfferForApproval(tx, { ...offerActor, reason, expectedVersion: offer.version }));
    await expect(transact(tx => approveOffer(tx, offerActor))).rejects.toThrow('Only the vacancy creator');
    const approved = await transact(tx => approveOffer(tx, { ...offerActor, actorUserId: approver.id }));
    await transact(tx => issueOffer(tx, { ...offerActor, recipient: email, expectedVersion: approved.version }));
    const accept = () => withOfferAcceptanceRetry(() => transact(tx => acceptOffer(tx, {
      organizationId: org.id, offerId: offer.id, applicantId: application.applicantId, offerVersionId: version.id, method: 'PORTAL',
    })));
    const [first, second] = await Promise.all([accept(), accept()]);
    expect(first.id).toBe(second.id);
    const startDate = '2035-02-20';
    await expectRedirect(adminStage5AgreementAction(form({
      applicationDbId: application.id, action: 'release', title: 'Synthetic agreement', version: '1',
      roleOffered: vacancy.title, startDate, workMode: 'REMOTE', compensationSalary: '100000 NGN',
      agreementText: 'Synthetic agreement text for the integration test only.', workingHours: 'Synthetic schedule',
      dutiesAndResponsibilities: 'Synthetic responsibilities', confidentialityAndDataProtection: 'Synthetic confidentiality',
      equipmentAndSystemAccess: 'Synthetic equipment',
    })), 'stage5_released');
    const agreement = await prisma.employmentAgreement.findUniqueOrThrow({ where: { applicationId: application.id } });
    await expectRedirect(submitStage5(form({
      expectedAgreementRevisionId: agreement.activeRevisionId!, signatureName,
      ...checked('agreementRead', 'understanding', 'onboardingStillRequired', 'accuracy', 'electronicSignatureConsent'),
    })), 'stage5_submitted');
    const signedAgreement = await approveStage(5, adminStage5Action);
    expect(signedAgreement.agreementRevisionId).toBe(agreement.activeRevisionId);

    const phone = '08030000000';
    await expectRedirect(submitStage6(form({
      fullLegalName: signatureName, dateOfBirth: '1995-01-02', residentialAddress: 'Synthetic Lagos address',
      currentCity: 'Lagos', stateOfResidence: 'Lagos', nationality: 'Nigerian', phoneNumber: phone, email,
      confirmedStartDate: startDate, workModeReadiness: 'Ready', equipmentNeeds: 'None', internetPowerReadiness: 'Ready',
      availabilityForOrientation: 'Ready', nextOfKinName: 'Synthetic Contact', nextOfKinRelationship: 'Sibling',
      nextOfKinPhone: phone, emergencyContactName: 'Synthetic Contact', emergencyContactRelationship: 'Sibling',
      emergencyContactPhone: phone, bankName: 'Synthetic bank', accountName: signatureName, accountNumber: '0000000000',
      signatureName, ...checked('declarationAccuracy', 'payrollProcessingConsent', 'employmentAdministrationConsent',
        'finalApprovalAcknowledgement', 'changeNotificationAgreement', 'electronicSignatureConsent'),
    })), 'stage6_submitted');
    await approveStage(6, adminStage6Action);
    await expectRedirect(submitStage7(form({
      signatureName, ...checked('privacyAcknowledgement', 'policyAcknowledgement', 'confidentialityAcknowledgement',
        'systemAccessAcknowledgement', 'communicationAcknowledgement', 'finalDeclaration',
        'finalHrApprovalUnderstanding', 'electronicSignatureConsent'),
    })), 'stage7_submitted');
    await approveStage(7, adminStage7Action);

    const final = form({ applicationDbId: application.id, action: 'finalize', expectedSubmissionId: '', ...checked(...stage8ChecklistKeys) });
    await prisma.hrUserRole.update({ where: { id: reviewerRole.id }, data: { revokedAt: new Date() } });
    await expectRedirect(adminStage8Action(final), '/hr/login');
    await prisma.hrUserRole.update({ where: { id: reviewerRole.id }, data: { revokedAt: null } });
    await expect(transact(tx => requireIndependentCompanyApproval(tx, { ...actor, applicationId: application.id }))).rejects.toThrow('One approved effective jurisdiction policy is required.');
    await expectRedirect(adminStage8Action(final), 'stage8_evidence_or_company_approval');
    expect(await prisma.hrEmployee.count({ where: { recruitmentApplicationId: application.id } })).toBe(0);
    expect(await prisma.jobApplication.findUnique({ where: { id: application.id }, select: { currentStageOrder: true, status: true } })).toEqual({ currentStageOrder: 8, status: 'Final Review' });
  } finally {
    await rm(uploadRoot, { recursive: true, force: true });
  }
}, 30_000);

it('rejects foreign role, permission and employee links while preserving valid same-tenant access', async () => {
  const target = new URL(process.env.DATABASE_URL ?? 'postgresql://missing/missing');
  expect([process.env.APP_ENV, target.hostname, target.port, target.pathname]).toEqual(['test', '127.0.0.1', '55439', '/za_mission_20261130']);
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

it('retains the current supervisor until a future reassignment and serializes competing graph changes', async () => {
  const target = new URL(process.env.DATABASE_URL ?? 'postgresql://missing/missing');
  expect([process.env.APP_ENV, target.hostname, target.port, target.pathname]).toEqual(['test', '127.0.0.1', '55439', '/za_mission_20261130']);
  const run = crypto.randomUUID();
  const org = await prisma.hrOrganization.create({ data: { slug: `supervisor-${run}`, name: 'Synthetic supervisor boundaries' } });
  const hr = await prisma.hrUser.create({ data: { organizationId: org.id, email: `hr-${run}@example.test`, status: 'ACTIVE', mfaEnabled: true, mfaSecretEncrypted: sealHrCredential(generateTotpSecret()) } });
  const role = await prisma.hrRole.create({ data: { organizationId: org.id, key: 'HR_ADMIN', name: 'Synthetic HR Admin' } });
  await prisma.hrUserRole.create({ data: { userId: hr.id, roleId: role.id } });
  const permission = await prisma.hrPermission.create({ data: { organizationId: org.id, key: 'supervisor.assign' } });
  await prisma.hrRolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
  const employees = await Promise.all(Array.from({ length: 5 }, (_, index) => prisma.hrEmployee.create({ data: { organizationId: org.id, employeeNumber: `SYN-${index}`, legalFirstName: 'Synthetic', lastName: `Employee ${index}`, employmentStatus: 'ACTIVE' } })));
  await createHrSession(hr.id);
  const now = new Date();
  const future = new Date(now.getTime() + 86_400_000);
  const form = (manager: string, employee: string, effectiveFrom: Date) => { const data = new FormData(); for (const [key, value] of Object.entries({ supervisorEmployeeId: manager, assignedEmployeeId: employee, effectiveFrom: effectiveFrom.toISOString(), reason: 'Synthetic supervisor fixture' })) data.set(key, value); return data; };
  await createSupervisorAssignmentAction(form(employees[0].id, employees[1].id, new Date(now.getTime() - 86_400_000)));
  await createSupervisorAssignmentAction(form(employees[2].id, employees[1].id, future));
  expect((await activeSupervisorForEmployee(prisma, { organizationId: org.id, employeeId: employees[1].id, now }))?.supervisorEmployeeId).toBe(employees[0].id);
  expect((await activeSupervisorForEmployee(prisma, { organizationId: org.id, employeeId: employees[1].id, now: future }))?.supervisorEmployeeId).toBe(employees[2].id);
  await expect(createSupervisorAssignmentAction(form(employees[1].id, employees[0].id, now))).rejects.toThrow('reporting cycle');
  const competing = await Promise.allSettled([
    createSupervisorAssignmentAction(form(employees[3].id, employees[4].id, now)),
    createSupervisorAssignmentAction(form(employees[4].id, employees[3].id, now)),
  ]);
  expect(competing.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  expect(await prisma.hrSupervisorAssignment.count({ where: { organizationId: org.id, assignedEmployeeId: { in: [employees[3].id, employees[4].id] } } })).toBe(1);
});

it('allocates unique public references concurrently across the global uniqueness boundary', async () => {
  const target = new URL(process.env.DATABASE_URL ?? 'postgresql://missing/missing');
  expect([process.env.APP_ENV, target.hostname, target.port, target.pathname]).toEqual(['test', '127.0.0.1', '55439', '/za_mission_20261130']);
  for (const kind of ['APPLICANT', 'APPLICATION', 'VACANCY'] as const) {
    const references = await Promise.all(Array.from({ length: 8 }, () => prisma.$transaction(tx => nextRecruitmentPublicNumber(tx, kind, new Date('2098-01-01T00:00:00Z')), { isolationLevel: 'ReadCommitted' })));
    expect(new Set(references).size).toBe(8);
    expect(references.every(reference => /^(APP|APL|VAC)-2098-\d{6,}$/.test(reference))).toBe(true);
  }
});
