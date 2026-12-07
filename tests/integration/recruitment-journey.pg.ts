import crypto from 'node:crypto';
import { afterAll, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';

// Only the Next request/cache/navigation adapters are replaced. Sessions,
// authorization, workflow services, audits and persistence remain real.
const request = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (key: string) => request.cookies.has(key) ? { value: request.cookies.get(key)! } : undefined, set: (key: string, value: string) => { request.cookies.set(key, value); } }),
  headers: async () => new Headers({ 'x-forwarded-for': '127.0.0.1' }),
}));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw Object.assign(new Error('NEXT_REDIRECT'), { url }); }, forbidden: () => { throw new Error('FORBIDDEN'); } }));

import { prisma } from '../../src/lib/prisma';
import { submitApplication } from '../../src/lib/hr/recruitment/applications';
import { approveStage1, approveStage2, approveStage3 } from '../../src/lib/workflow';
import { assertRecruitmentStageAccess } from '../../src/lib/hr/recruitment/stage-access';
import { createOffer, approveOffer, issueOffer, acceptOffer } from '../../src/lib/hr/recruitment/offers';
import { withOfferAcceptanceRetry } from '../../src/lib/hr/recruitment/acceptance-retry';
import { updateRecruitmentRequirement } from '../../src/lib/hr/recruitment/handover';
import { adminStage5Action, adminStage6Action, adminStage7Action, adminStage8Action } from '../../src/app/admin/applications/actions';
import { stage8ChecklistKeys } from '../../src/lib/hiring';
import { createHrSession, getAuthenticatedHrUser } from '../../src/lib/hr/auth/session';
import { canAccessEmployee } from '../../src/lib/hr/permissions/authorize';
import { createLinkedEmployeeInvitation } from '../../src/lib/hr/recruitment/employee-access';
import { consumeHrInvitation } from '../../src/lib/hr/auth/invitations';
import { sealHrCredential, unsealHrCredential } from '../../src/lib/hr/auth/crypto';
import { generateTotpSecret, totpCode } from '../../src/lib/hr/auth/totp';
import { enableMfaAction } from '../../src/app/hr/security/actions';
import { activateReadyEmployee } from '../../src/lib/hr/recruitment/prehire';
import { createSupervisorAssignmentAction } from '../../src/app/hr/admin/assignments/actions';
import { activeSupervisorForEmployee } from '../../src/lib/hr/supervisors/scope';
import { nextRecruitmentPublicNumber } from '../../src/lib/hr/recruitment/public-number';

afterAll(async () => { vi.unstubAllGlobals(); await prisma.$disconnect(); });

it('connects a synthetic eight-stage application to one activated employee while enforcing real scope, evidence and security gates', async () => {
  const target = new URL(process.env.DATABASE_URL ?? 'postgresql://missing/missing');
  expect([process.env.APP_ENV, target.hostname, target.port, target.pathname]).toEqual(['test', '127.0.0.1', '55439', '/za_mission_20261130']);
  const network = vi.fn(() => { throw new Error('External network is forbidden in this fixture'); });
  vi.stubGlobal('fetch', network);
  const run = crypto.randomUUID();
  const org = await prisma.hrOrganization.create({ data: { slug: `journey-${run}`, name: 'Synthetic recruitment journey' } });
  const hr = await prisma.hrUser.create({ data: { organizationId: org.id, email: `hr-${run}@example.test`, status: 'ACTIVE', mfaEnabled: true, mfaSecretEncrypted: sealHrCredential(generateTotpSecret()) } });
  const role = await prisma.hrRole.create({ data: { organizationId: org.id, key: 'HR_ADMIN', name: 'Synthetic HR Admin' } });
  const roleGrant = await prisma.hrUserRole.create({ data: { userId: hr.id, roleId: role.id } });
  await prisma.hrRole.create({ data: { organizationId: org.id, key: 'EMPLOYEE', name: 'Synthetic Employee' } });
  const department = await prisma.hrDepartment.create({ data: { organizationId: org.id, code: 'SYN', name: 'Synthetic department' } });
  const position = await prisma.hrPosition.create({ data: { organizationId: org.id, departmentId: department.id, code: 'SYN', title: 'Synthetic test role', lifecycleStatus: 'OPEN' } });
  const entity = await prisma.hrLegalEntity.create({ data: { organizationId: org.id, code: 'SYN', name: 'Synthetic entity', countryCode: 'NG', defaultCurrency: 'NGN', timezone: 'UTC', effectiveFrom: new Date('2026-01-01Z') } });
  const team = await prisma.hrHiringTeam.create({ data: { organizationId: org.id, name: 'Synthetic hiring team', createdById: hr.id } });
  await prisma.hrHiringTeamMember.create({ data: { hiringTeamId: team.id, userId: hr.id, addedById: hr.id, effectiveFrom: new Date('2026-01-01Z') } });
  const vacancy = await prisma.hrVacancy.create({ data: { organizationId: org.id, vacancyNumber: `SYN-${run}`, publicSlug: `synthetic-${run}`, title: position.title, departmentId: department.id, hiringTeamId: team.id, vacancyOwnerId: hr.id, responsibleHrTeamId: team.id, responsibleHrUserId: hr.id, employmentType: 'FULL_TIME', workMode: 'REMOTE', numberOfOpenings: 2, description: 'Synthetic isolated recruitment test', responsibilities: [], minimumQualifications: [], preferredQualifications: [], requiredDocuments: [], screeningQuestions: [], status: 'OPEN', createdById: hr.id, updatedById: hr.id } });
  const input = { organizationId: org.id, vacancyId: vacancy.id, idempotencyKey: `intake-${run}`, firstName: 'Synthetic', lastName: 'Candidate', email: `candidate-${run}@example.test`, privacyConsent: true as const };
  const application = await prisma.$transaction(tx => submitApplication(tx, input), { isolationLevel: 'Serializable' });
  expect((await prisma.$transaction(tx => submitApplication(tx, input), { isolationLevel: 'Serializable' })).id).toBe(application.id);
  expect(await prisma.hiringStage.count({ where: { applicationId: application.id } })).toBe(8);
  const stages = await prisma.hiringStage.findMany({ where: { applicationId: application.id } });
  const byOrder = new Map(stages.map(stage => [stage.stageOrder, stage]));
  async function signedSubmission(order: number, payload: Prisma.InputJsonValue) {
    return prisma.stageSubmission.create({ data: { stageId: byOrder.get(order)!.id, version: 1, payload, status: 'Submitted', submittedAt: new Date(), signature: { create: { typedName: 'Synthetic Candidate', confirmed: true } } } });
  }
  const idSubmission = await signedSubmission(2, { primaryIdType: 'SYNTHETIC', primaryIdNumber: 'TEST-ONLY' });
  const idDocument = await prisma.uploadedDocument.create({ data: { applicationId: application.id, kind: 'primary-id', fileName: 'synthetic-id.txt', mimeType: 'text/plain', sizeBytes: 20, storageKey: `synthetic/${run}/id` } });
  await prisma.applicantDocument.create({ data: { submissionId: idSubmission.id, uploadedDocumentId: idDocument.id } });
  await signedSubmission(3, { syntheticAssessment: 'Reviewed fixture' });
  for (const [order, approve] of [[1, approveStage1], [2, approveStage2], [3, approveStage3]] as const) {
    await approve(application.id, hr.email, 'Synthetic review', tx => assertRecruitmentStageAccess(tx, { organizationId: org.id, applicationId: application.id, actorUserId: hr.id, stage: order }));
  }
  const startDate = new Date(Date.now() - 86_400_000);
  const { offer } = await prisma.$transaction(tx => createOffer(tx, { organizationId: org.id, applicationId: application.id, actorUserId: hr.id, positionId: position.id, positionTitle: position.title, departmentId: department.id, legalEntityId: entity.id, employmentType: 'FULL_TIME', salary: 100000, currency: 'NGN', payFrequency: 'MONTHLY', workMode: 'REMOTE', start: { kind: 'DATE_ONLY', date: startDate.toISOString().slice(0, 10) }, contractType: 'PERMANENT', expiresAt: new Date(Date.now() + 7 * 86_400_000) }), { isolationLevel: 'Serializable' });
  const approved = await prisma.$transaction(tx => approveOffer(tx, { organizationId: org.id, offerId: offer.id, actorUserId: hr.id }), { isolationLevel: 'Serializable' });
  await prisma.$transaction(tx => issueOffer(tx, { organizationId: org.id, offerId: offer.id, actorUserId: hr.id, recipient: input.email, expectedVersion: approved.version }), { isolationLevel: 'Serializable' });
  const issued = await prisma.hrRecruitmentOffer.findUniqueOrThrow({ where: { id: offer.id } });
  const accept = () => withOfferAcceptanceRetry(() => prisma.$transaction(tx => acceptOffer(tx, { organizationId: org.id, offerId: offer.id, applicantId: application.applicantId, offerVersionId: issued.activeVersionId!, method: 'SYNTHETIC_ACCEPTANCE' }), { isolationLevel: 'Serializable' }));
  const accepted = await Promise.all([accept(), accept()]);
  expect(accepted[0].id).toBe(accepted[1].id);
  const agreement = await prisma.employmentAgreement.create({ data: { applicationId: application.id, agreementText: 'Synthetic agreement only; no legal effect', roleSchedule: {}, status: 'Candidate Submitted', candidateSubmittedAt: new Date() } });
  const agreementSubmission = await signedSubmission(5, { agreementId: agreement.id });
  const onboardingSubmission = await signedSubmission(6, { preferredName: 'Synthetic', residentialAddress: 'Test fixture address', currentCity: 'Test fixture city', emergencyContactName: 'Synthetic Contact', emergencyContactRelationship: 'Fixture', emergencyContactPhone: '0000000000' });
  const acknowledgement = await signedSubmission(7, { syntheticAcknowledgements: true });
  await createHrSession(hr.id);
  const form = (values: Record<string, string>) => { const data = new FormData(); for (const [key, value] of Object.entries(values)) data.set(key, value); return data; };
  async function decision(action: (data: FormData) => Promise<void>, submissionId: string, success: string) {
    await expect(action(form({ applicationDbId: application.id, action: 'approve', expectedSubmissionId: submissionId }))).rejects.toMatchObject({ message: 'NEXT_REDIRECT', url: expect.stringContaining(success) });
  }
  await decision(adminStage5Action, agreementSubmission.id, 'stage5_approved');
  await decision(adminStage6Action, onboardingSubmission.id, 'stage6_approved');
  await decision(adminStage7Action, acknowledgement.id, 'stage7_approved');
  const handover = await prisma.hrRecruitmentHandover.findFirstOrThrow({ where: { applicationId: application.id } });
  const requirements = await prisma.hrRecruitmentRequirement.findMany({ where: { handoverId: handover.id } });
  for (const requirement of requirements) await prisma.$transaction(tx => updateRecruitmentRequirement(tx, { organizationId: org.id, requirementId: requirement.id, actorUserId: hr.id, expectedVersion: requirement.version, to: 'VERIFIED', reason: 'Synthetic fixture verification only; no real eligibility decision' }), { isolationLevel: 'Serializable' });
  const finalForm = (expectedSubmissionId = '') => form({ applicationDbId: application.id, action: 'finalize', expectedSubmissionId, ...Object.fromEntries(stage8ChecklistKeys.map(key => [key, 'on'])) });
  await prisma.hrUserRole.update({ where: { id: roleGrant.id }, data: { revokedAt: new Date() } });
  const foreignOrg = await prisma.hrOrganization.create({ data: { slug: `foreign-role-${run}`, name: 'Synthetic foreign role owner' } });
  const foreignRole = await prisma.hrRole.create({ data: { organizationId: foreignOrg.id, key: 'HR_ADMIN', name: 'Foreign synthetic HR role' } });
  await prisma.hrUserRole.create({ data: { userId: hr.id, roleId: foreignRole.id } });
  await expect(adminStage8Action(finalForm())).rejects.toMatchObject({ url: expect.stringContaining('stage_authority_changed') });
  expect(await prisma.hrEmployee.count({ where: { recruitmentApplicationId: application.id } })).toBe(0);
  await prisma.hrUserRole.update({ where: { id: roleGrant.id }, data: { revokedAt: null } });
  await expect(adminStage8Action(finalForm())).rejects.toMatchObject({ message: 'NEXT_REDIRECT', url: expect.stringContaining('stage8_finalized') });
  const employee = await prisma.hrEmployee.findUniqueOrThrow({ where: { recruitmentApplicationId: application.id } });
  expect(employee.employmentStatus).toBe('PRE_HIRE');
  expect((await prisma.hrCandidateEmployeeLink.findUniqueOrThrow({ where: { applicantId: application.applicantId } })).employeeId).toBe(employee.id);
  expect(await prisma.hrEmployeeAssignment.count({ where: { employeeId: employee.id } })).toBe(1);
  expect(await prisma.applicantDocument.count({ where: { submissionId: idSubmission.id, uploadedDocumentId: idDocument.id } })).toBe(1);
  const finalSubmission = await prisma.stageSubmission.findFirstOrThrow({ where: { stageId: byOrder.get(8)!.id }, orderBy: { version: 'desc' } });
  await expect(adminStage8Action(finalForm(finalSubmission.id))).rejects.toMatchObject({ url: expect.stringContaining('already_approved') });
  expect(await prisma.hrPreHireConversion.count({ where: { applicationId: application.id } })).toBe(1);
  await prisma.hrEmployee.update({ where: { id: employee.id }, data: { companyEmail: `synthetic-${run}@zentricanalytics.com` } });
  const linked = await createLinkedEmployeeInvitation({ organizationId: org.id, employeeId: employee.id, actorUserId: hr.id });
  const mail = await prisma.hrEmailOutbox.findFirstOrThrow({ where: { invitationId: linked.invitationId } });
  const payload = mail.payload as { credentialEnvelope: string };
  const token = unsealHrCredential(payload.credentialEnvelope);
  const user = await consumeHrInvitation(token, 'SyntheticOnly!Password123');
  await expect(consumeHrInvitation(token, 'SyntheticOnly!Password123')).rejects.toThrow();
  await expect(prisma.$transaction(tx => activateReadyEmployee(tx, { organizationId: org.id, employeeId: employee.id, actorUserId: hr.id, source: 'USER' }), { isolationLevel: 'Serializable' })).rejects.toThrow('security');
  await createHrSession(user.id);
  await expect(enableMfaAction(form({ code: totpCode(unsealHrCredential(user.mfaSecretEncrypted!)) }))).rejects.toMatchObject({ message: 'NEXT_REDIRECT', url: '/hr' });
  const activation = await prisma.$transaction(tx => activateReadyEmployee(tx, { organizationId: org.id, employeeId: employee.id, actorUserId: hr.id, source: 'USER' }), { isolationLevel: 'Serializable' });
  const repeated = await prisma.$transaction(tx => activateReadyEmployee(tx, { organizationId: org.id, employeeId: employee.id, actorUserId: hr.id, source: 'USER' }), { isolationLevel: 'Serializable' });
  expect(repeated.id).toBe(activation.id);
  expect((await prisma.hrEmployee.findUniqueOrThrow({ where: { id: employee.id } })).employmentStatus).toBe('ACTIVE');
  expect(await prisma.hrEmployeeStatusHistory.count({ where: { employeeId: employee.id, newStatus: 'ACTIVE' } })).toBe(1);
  expect(network).not.toHaveBeenCalled();
  console.log('PASS synthetic PostgreSQL recruitment journey: real session/role revocation, intake retry, eight stage approvals, concurrent offer acceptance, preserved document links, one employee/conversion, invitation single use, MFA gate and idempotent activation. Signed candidate submissions and file metadata are explicit synthetic fixtures; browser upload/scanner/provider operations are not covered.');
});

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
