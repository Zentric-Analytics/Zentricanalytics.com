import crypto from 'node:crypto';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

// Only Next's request/cache/navigation adapters are substituted. The actual
// sessions, actions, permission helpers, accounting and PostgreSQL are used.
const request = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (key: string) => request.cookies.has(key) ? { value: request.cookies.get(key)! } : undefined, set: (key: string, value: string) => request.cookies.set(key, value) }), headers: async () => new Headers() }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw new Error(url); }, forbidden: () => { throw new Error('FORBIDDEN'); } }));

import { prisma } from '../../src/lib/prisma';
import { createHrSession, getAuthenticatedHrUser } from '../../src/lib/hr/auth/session';
import { sealHrCredential } from '../../src/lib/hr/auth/crypto';
import { canAccessEmployee } from '../../src/lib/hr/permissions/authorize';
import { createSupervisorAssignmentAction, endSupervisorAssignmentAction } from '../../src/app/hr/admin/assignments/actions';
import { activeSupervisorForEmployee } from '../../src/lib/hr/supervisors/scope';

beforeEach(() => {
  const url = new URL(process.env.DATABASE_URL!);
  expect([process.env.APP_ENV, url.hostname, url.port, url.pathname]).toEqual(['test', '127.0.0.1', '55439', '/za_mission_20261130']);
  request.cookies.clear();
});
afterAll(async () => { await prisma.$disconnect(); });
const form = (values: Record<string, string>) => { const data = new FormData(); for (const [key, value] of Object.entries(values)) data.set(key, value); return data; };
async function actor() {
  const run = crypto.randomUUID();
  const org = await prisma.hrOrganization.create({ data: { slug: `remediation-${run}`, name: 'Synthetic remediation fixture' } });
  const user = await prisma.hrUser.create({ data: { organizationId: org.id, email: `${run}@example.test`, status: 'ACTIVE', mfaEnabled: true, mfaSecretEncrypted: sealHrCredential('JBSWY3DPEHPK3PXP') } });
  const role = await prisma.hrRole.create({ data: { organizationId: org.id, key: 'HR_ADMIN', name: 'Synthetic HR authority' } });
  await prisma.hrUserRole.create({ data: { userId: user.id, roleId: role.id } });
  for (const key of ['supervisor.assign', 'supervisor.revoke', 'supervisor.read_team', 'leave.request']) {
    const permission = await prisma.hrPermission.create({ data: { organizationId: org.id, key } });
    await prisma.hrRolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
  }
  await createHrSession(user.id);
  return { org, user };
}
async function employee(organizationId: string, number: string, userId?: string) {
  return prisma.hrEmployee.create({ data: { organizationId, employeeNumber: number, legalFirstName: 'Synthetic', lastName: 'Employee', employmentStatus: 'ACTIVE', userId } });
}

it('revokes a currently effective ENDED manager immediately and preserves the scheduled replacement', async () => {
  const { org, user } = await actor();
  const [manager, target, replacement] = await Promise.all([employee(org.id, 'MANAGER', user.id), employee(org.id, 'TARGET'), employee(org.id, 'REPLACEMENT')]);
  const cutover = new Date(Date.now() + 86_400_000);
  const assign = (id: string, from: Date) => createSupervisorAssignmentAction(form({ supervisorEmployeeId: id, assignedEmployeeId: target.id, effectiveFrom: from.toISOString(), reason: 'Synthetic scheduled replacement' }));
  await assign(manager.id, new Date(Date.now() - 86_400_000));
  await assign(replacement.id, cutover);
  const current = await activeSupervisorForEmployee(prisma, { organizationId: org.id, employeeId: target.id });
  expect(current?.status).toBe('ENDED');
  expect(await canAccessEmployee(user.id, target.id)).toBe(true);
  await endSupervisorAssignmentAction(form({ id: current!.id, reason: 'Synthetic immediate revocation' }));
  expect(await canAccessEmployee(user.id, target.id)).toBe(false);
  expect(await activeSupervisorForEmployee(prisma, { organizationId: org.id, employeeId: target.id })).toBeNull();
  expect((await activeSupervisorForEmployee(prisma, { organizationId: org.id, employeeId: target.id, now: new Date(cutover.getTime() + 1) }))?.supervisorEmployeeId).toBe(replacement.id);
  const audit = await prisma.hrAuditEvent.findFirstOrThrow({ where: { entityId: current!.id, action: 'hr.supervisor.assignment.ended' } });
  expect(audit.previousValues).toMatchObject({ status: 'ENDED', effectiveTo: cutover.toISOString() });
  await expect(endSupervisorAssignmentAction(form({ id: current!.id, reason: 'Repeat synthetic revocation' }))).rejects.toThrow('no current authority');
});

it('does not let immediate revocation cancel a future-only or foreign assignment', async () => {
  const { org, user } = await actor();
  const [manager, target] = await Promise.all([employee(org.id, 'MANAGER'), employee(org.id, 'TARGET')]);
  await createSupervisorAssignmentAction(form({ supervisorEmployeeId: manager.id, assignedEmployeeId: target.id, effectiveFrom: new Date(Date.now() + 86_400_000).toISOString(), reason: 'Synthetic future appointment' }));
  const future = await prisma.hrSupervisorAssignment.findFirstOrThrow({ where: { organizationId: org.id } });
  await expect(endSupervisorAssignmentAction(form({ id: future.id, reason: 'Synthetic immediate revoke' }))).rejects.toThrow('no current authority');
  const foreign = await prisma.hrOrganization.create({ data: { slug: `foreign-${crypto.randomUUID()}`, name: 'Synthetic foreign fixture' } });
  const other = await employee(foreign.id, 'OTHER');
  const assignment = await prisma.hrSupervisorAssignment.create({ data: { organizationId: foreign.id, supervisorEmployeeId: other.id, assignmentType: 'DIRECT_REPORT', assignedEmployeeId: other.id, capabilities: [], effectiveFrom: new Date(Date.now() - 1000), assignedByUserId: user.id, reason: 'Synthetic foreign row' } });
  await expect(endSupervisorAssignmentAction(form({ id: assignment.id, reason: 'Synthetic cross-tenant revoke' }))).rejects.toThrow('no current authority');
  expect((await prisma.hrSupervisorAssignment.findUniqueOrThrow({ where: { id: assignment.id } })).status).toBe('ACTIVE');
});

it('serializes competing reassignment and revocation without retaining successfully revoked authority', async () => {
  const { org, user } = await actor();
  const [manager, target, next] = await Promise.all([employee(org.id, 'MANAGER', user.id), employee(org.id, 'TARGET'), employee(org.id, 'NEXT')]);
  await createSupervisorAssignmentAction(form({ supervisorEmployeeId: manager.id, assignedEmployeeId: target.id, effectiveFrom: new Date(Date.now() - 86_400_000).toISOString(), reason: 'Synthetic current appointment' }));
  const row = await prisma.hrSupervisorAssignment.findFirstOrThrow({ where: { organizationId: org.id } });
  const results = await Promise.allSettled([
    endSupervisorAssignmentAction(form({ id: row.id, reason: 'Synthetic competing revocation' })),
    createSupervisorAssignmentAction(form({ supervisorEmployeeId: next.id, assignedEmployeeId: target.id, effectiveFrom: new Date(Date.now() + 86_400_000).toISOString(), reason: 'Synthetic competing replacement' })),
  ]);
  expect(results.some(result => result.status === 'fulfilled')).toBe(true);
  if (results[0].status === 'rejected') await endSupervisorAssignmentAction(form({ id: row.id, reason: 'Synthetic retry after conflict' }));
  expect(await canAccessEmployee(user.id, target.id)).toBe(false);
  const current = await prisma.hrSupervisorAssignment.count({ where: { organizationId: org.id, assignedEmployeeId: target.id, effectiveFrom: { lte: new Date() }, OR: [{ status: 'ACTIVE', effectiveTo: null }, { status: { in: ['ACTIVE', 'ENDED'] }, effectiveTo: { gt: new Date() } }] } });
  expect(current).toBe(0);
});

it('rejects malformed foreign employee authority while retaining legitimate same-tenant access', async () => {
  const { org, user } = await actor();
  const foreign = await prisma.hrOrganization.create({ data: { slug: `foreign-${crypto.randomUUID()}`, name: 'Synthetic foreign fixture' } });
  const manager = await employee(foreign.id, 'FOREIGN', user.id);
  const target = await employee(org.id, 'TARGET');
  await prisma.hrSupervisorAssignment.create({ data: { organizationId: org.id, supervisorEmployeeId: manager.id, assignedEmployeeId: target.id, assignmentType: 'DIRECT_REPORT', capabilities: ['supervisor.read_team'], effectiveFrom: new Date(Date.now() - 1000), assignedByUserId: user.id, reason: 'Synthetic malformed link' } });
  expect((await getAuthenticatedHrUser())?.user.employee).toBeNull();
  expect(await canAccessEmployee(user.id, target.id)).toBe(false);
  await prisma.hrEmployee.update({ where: { id: manager.id }, data: { userId: null } });
  const legitimate = await employee(org.id, 'LEGITIMATE', user.id);
  await createSupervisorAssignmentAction(form({ supervisorEmployeeId: legitimate.id, assignedEmployeeId: target.id, effectiveFrom: new Date().toISOString(), reason: 'Synthetic valid same-tenant link' }));
  expect(await canAccessEmployee(user.id, target.id)).toBe(true);
  expect(await canAccessEmployee(user.id, legitimate.id)).toBe(true);
  expect(await canAccessEmployee(user.id, manager.id)).toBe(false);
});
