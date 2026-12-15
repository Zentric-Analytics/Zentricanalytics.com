import { randomUUID } from 'node:crypto';
import { afterAll, expect, it, vi } from 'vitest';

const request = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (key: string) => request.cookies.has(key) ? { value: request.cookies.get(key)! } : undefined,
    set: (key: string, value: string) => { request.cookies.set(key, value); },
    delete: (key: string) => { request.cookies.delete(key); },
  }),
}));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw Object.assign(new Error('NEXT_REDIRECT'), { url }); } }));

import { prisma } from '@/lib/prisma';
import { sealHrCredential } from '@/lib/hr/auth/crypto';
import { createHrSession, HR_SESSION_COOKIE } from '@/lib/hr/auth/session';
import { adminStage8ReopenAction } from '@/app/admin/applications/actions';

afterAll(() => prisma.$disconnect());

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

async function expectRedirect(result: Promise<unknown>, url: string) {
  await expect(result).rejects.toMatchObject({ message: 'NEXT_REDIRECT', url: expect.stringContaining(url) });
}

it('reopens only through the primary administrator and preserves decisions while queuing one notice', async () => {
  const target = new URL(process.env.DATABASE_URL ?? 'postgresql://missing/missing');
  expect([process.env.APP_ENV, target.hostname, target.port]).toEqual(['test', '127.0.0.1', '55439']);
  expect(['/zentric_purge_acceptance_final', '/zentric_final_release_acceptance_20261214']).toContain(target.pathname);
  const stamp = randomUUID();
  const organization = await prisma.hrOrganization.create({ data: { slug: `stage8-reopen-${stamp}`, name: 'Synthetic reopen tenant' } });
  const role = await prisma.hrRole.create({ data: { organizationId: organization.id, key: 'ADMIN', name: 'Synthetic administrator' } });
  const permission = await prisma.hrPermission.create({ data: { organizationId: organization.id, key: 'recruitment.admin' } });
  await prisma.hrRolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
  const primary = await prisma.hrUser.create({ data: { organizationId: organization.id, email: `primary-${stamp}@example.test`, status: 'ACTIVE',
    isPrimaryAdmin: true, mfaEnabled: true, mfaSecretEncrypted: sealHrCredential('JBSWY3DPEHPK3PXP') } });
  const ordinary = await prisma.hrUser.create({ data: { organizationId: organization.id, email: `ordinary-${stamp}@example.test`, status: 'ACTIVE',
    mfaEnabled: true, mfaSecretEncrypted: sealHrCredential('JBSWY3DPEHPK3PXP') } });
  await prisma.hrUserRole.createMany({ data: [{ userId: primary.id, roleId: role.id }, { userId: ordinary.id, roleId: role.id }] });
  const vacancy = await prisma.hrVacancy.create({ data: { organizationId: organization.id, vacancyNumber: `SYN-${stamp}`, publicSlug: `syn-${stamp}`,
    title: 'Synthetic vacancy', vacancyOwnerId: primary.id, responsibleHrUserId: primary.id, employmentType: 'FULL_TIME', workMode: 'REMOTE', numberOfOpenings: 2,
    applicationLimit: 2, description: 'Test fixture', responsibilities: [], minimumQualifications: [], preferredQualifications: [],
    requiredDocuments: [], screeningQuestions: [], status: 'OPEN', createdById: primary.id, updatedById: primary.id } });
  const applicant = await prisma.applicant.create({ data: { organizationId: organization.id, fullName: 'Synthetic candidate', firstName: 'Synthetic',
    lastName: 'Candidate', email: `candidate-${stamp}@example.test` } });
  const application = await prisma.jobApplication.create({ data: { organizationId: organization.id, vacancyId: vacancy.id,
    applicantId: applicant.id, applicationId: `SYN-${stamp}`, roleAppliedFor: vacancy.title, status: 'Rejected', recruitmentStatus: 'REJECTED',
    currentStageOrder: 8, privacyConsent: true, stages: { create: Array.from({ length: 8 }, (_, index) => ({
      stageOrder: index + 1, stageKey: `synthetic-stage-${index + 1}`, title: `Synthetic Stage ${index + 1}`,
      status: index === 7 ? 'Rejected' : 'Approved',
    })) } } });
  const stages = await prisma.hiringStage.findMany({ where: { applicationId: application.id }, orderBy: { stageOrder: 'asc' } });
  await prisma.stageApproval.createMany({ data: stages.map(stage => ({ stageId: stage.id, action: stage.stageOrder === 8 ? 'Rejected' : 'Approved',
    adminEmail: primary.email, notes: stage.stageOrder === 8 ? 'Original synthetic rejection' : 'Synthetic approval' })) });
  const priorRejection = await prisma.hrEmailOutbox.create({ data: { organizationId: organization.id, recipient: applicant.email,
    template: 'hr-application-rejected', subject: 'Previous rejection', payload: { applicationId: application.id, applicationVersion: 1 },
    status: 'DELIVERED', idempotencyKey: `prior-rejection:${application.id}` } });

  request.cookies.clear();
  await createHrSession(ordinary.id);
  await expectRedirect(adminStage8ReopenAction(form({ applicationDbId: application.id, reason: 'Synthetic test unauthorized actor' })), '?error=stage8_reopen_blocked');
  expect(await prisma.jobApplication.findUniqueOrThrow({ where: { id: application.id }, select: { status: true, version: true } })).toEqual({ status: 'Rejected', version: 1 });
  expect(await prisma.hrEmailOutbox.count({ where: { organizationId: organization.id, template: 'hr-application-reopened' } })).toBe(0);

  request.cookies.clear();
  await createHrSession(primary.id);
  await expectRedirect(adminStage8ReopenAction(form({ applicationDbId: application.id, reason: 'Owner-authorized synthetic reopening test' })), 'stage8_reopened');
  expect(await prisma.jobApplication.findUniqueOrThrow({ where: { id: application.id }, select: { status: true, recruitmentStatus: true, currentStageOrder: true, version: true } }))
    .toEqual({ status: 'Final Review', recruitmentStatus: 'FINAL_REVIEW', currentStageOrder: 8, version: 2 });
  const after = await prisma.hiringStage.findMany({ where: { applicationId: application.id }, orderBy: { stageOrder: 'asc' }, include: { approvals: true } });
  expect(after.slice(0, 7).map(stage => stage.status)).toEqual(Array(7).fill('Approved'));
  expect(after[7].status).toBe('Available');
  expect(after[7].approvals.map(approval => approval.action)).toEqual(['Rejected', 'Reopened']);
  expect(await prisma.hrApplicationStageHistory.count({ where: { applicationId: application.id, source: 'STAGE8_REOPEN' } })).toBe(1);
  expect(await prisma.hrAuditEvent.count({ where: { entityId: application.id, action: 'hr.recruitment.stage8.reopened' } })).toBe(1);
  expect(await prisma.hrPreHireConversion.count({ where: { applicationId: application.id } })).toBe(0);
  expect(await prisma.hrEmployee.count({ where: { recruitmentApplicationId: application.id } })).toBe(0);
  expect(await prisma.hrApplicationReviewTask.count({ where: { applicationId: application.id, status: 'OPEN' } })).toBe(1);
  expect(await prisma.hrEmailOutbox.count({ where: { organizationId: organization.id, template: 'hr-application-reopened', status: 'PENDING',
    idempotencyKey: `stage8-reopened:${application.id}:2` } })).toBe(1);
  expect((await prisma.hrEmailOutbox.findUniqueOrThrow({ where: { id: priorRejection.id } })).status).toBe('DELIVERED');
});
