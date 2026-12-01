import crypto from 'node:crypto';
import path from 'node:path';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (k: string) => state.cookies.has(k) ? { value: state.cookies.get(k)! } : undefined, set: (k: string, v: string) => state.cookies.set(k, v) }) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: () => { throw new Error('TEST_REDIRECT'); }, forbidden: () => { throw new Error('TEST_FORBIDDEN'); } }));
import { prisma } from '../../src/lib/prisma';
import { createHrSession } from '../../src/lib/hr/auth/session';
import { sealHrCredential } from '../../src/lib/hr/auth/crypto';
import { createAssetAction, assignAssetAction, acknowledgeAssetAction, returnAssetAction } from '../../src/app/hr/admin/assets/actions';
import { createHiringTeamAction, addHiringTeamMemberAction, endHiringTeamMemberAction, deactivateHiringTeamAction } from '../../src/app/hr/admin/hiring-teams/actions';
import { publishWorkflowDefinitionAction, startWorkflowAction, decideWorkflowStageAction } from '../../src/app/hr/admin/workflows/actions';
import { updateOrganizationSettingsAction } from '../../src/app/hr/admin/settings/actions';
import { suspendHrUserAction, reactivateHrUserAction } from '../../src/app/hr/admin/users/actions';
import { createProbationAction } from '../../src/app/hr/admin/employment-lifecycle/actions';
import { createLeaveTypeAction, createLeavePolicyAction } from '../../src/app/hr/admin/leave/actions';
import { createOrganizationRecordAction } from '../../src/app/hr/admin/organization/actions';
beforeEach(async () => {
  state.cookies.clear(); const u = new URL(process.env.DATABASE_URL!);
  expect([process.env.APP_ENV, u.hostname, u.port, u.pathname]).toEqual(['test', '127.0.0.1', '55439', '/za_mission_20261130']);
  const [r] = await prisma.$queryRawUnsafe<Array<{ directory: string }>>("SELECT current_setting('data_directory') AS directory");
  expect(path.resolve(r.directory)).toBe(path.resolve('../level2/ZA-LEVEL2-PRODUCTION-ACCEPTANCE-AND-RELEASE-READINESS/pg-data'));
});
afterAll(async () => prisma.$disconnect());
const form = (v: Record<string, string>) => { const f = new FormData(); for (const [k, value] of Object.entries(v)) f.set(k, value); return f; };
async function fixture() {
  const org = await prisma.hrOrganization.create({ data: { slug: `l2-ops-${crypto.randomUUID()}`, name: 'Synthetic operations tenant' } });
  const role = await prisma.hrRole.create({ data: { organizationId: org.id, key: 'HR_ADMIN', name: 'Synthetic operations administrator' } });
  for (const key of ['asset.manage', 'asset.assign', 'asset.return', 'asset.read_self', 'hiring_team.create', 'hiring_team.manage_members', 'hiring_team.deactivate', 'workflow.create', 'workflow.assign', 'workflow.task.complete', 'settings.manage', 'user.suspend', 'user.update', 'workforce_event.create', 'leave.policy.manage', 'organization.structure.manage']) {
    const permission = await prisma.hrPermission.create({ data: { organizationId: org.id, key } });
    await prisma.hrRolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
  }
  const users = [];
  for (let i = 0; i < 3; i++) {
    const user = await prisma.hrUser.create({ data: { organizationId: org.id, email: `ops-${crypto.randomUUID()}@example.test`, status: 'ACTIVE', mfaEnabled: true, mfaSecretEncrypted: sealHrCredential('JBSWY3DPEHPK3PXP') } });
    await prisma.hrUserRole.create({ data: { userId: user.id, roleId: role.id } }); users.push(user);
  }
  const employee = await prisma.hrEmployee.create({ data: { organizationId: org.id, userId: users[0].id, employeeNumber: 'EMP', legalFirstName: 'Synthetic', lastName: 'Operations', employmentStatus: 'ACTIVE' } });
  await createHrSession(users[0].id); return { org, users, employee };
}
async function issue(f: Awaited<ReturnType<typeof fixture>>) {
  await createAssetAction(form({ assetTag: 'laptop-1', type: 'Laptop', name: 'Synthetic laptop', currency: 'NGN', condition: 'NEW' }));
  const asset = await prisma.hrAsset.findFirstOrThrow({ where: { organizationId: f.org.id } });
  await assignAssetAction(form({ assetId: asset.id, employeeId: f.employee.id, assignedAt: '2026-01-01', expectedReturnAt: '2027-01-01', issueCondition: 'NEW' }));
  return { asset, assignment: await prisma.hrAssetAssignment.findFirstOrThrow({ where: { assetId: asset.id } }) };
}
it('completes asset issue, receipt and return, rejecting invalid dates, foreign ownership and repeated return without extra events', async () => {
  const foreign = await fixture(), f = await fixture(), issued = await issue(f);
  expect((await prisma.hrAsset.findUniqueOrThrow({ where: { id: issued.asset.id } })).status).toBe('ASSIGNED');
  await expect(assignAssetAction(form({ assetId: issued.asset.id, employeeId: foreign.employee.id, assignedAt: '2026-01-01', issueCondition: 'NEW' }))).rejects.toThrow();
  await acknowledgeAssetAction(form({ assignmentId: issued.assignment.id }));
  await expect(returnAssetAction(form({ assignmentId: issued.assignment.id, returnedAt: '2025-12-31', returnCondition: 'GOOD', returnNotes: 'Synthetic return' }))).rejects.toThrow('Return date cannot precede');
  const returned = form({ assignmentId: issued.assignment.id, returnedAt: '2026-12-01', returnCondition: 'GOOD', returnNotes: 'Synthetic return' });
  await returnAssetAction(returned); await expect(returnAssetAction(returned)).rejects.toThrow();
  expect((await prisma.hrAsset.findUniqueOrThrow({ where: { id: issued.asset.id } })).status).toBe('AVAILABLE');
  expect(await prisma.hrAuditEvent.count({ where: { entityId: issued.assignment.id, action: 'hr.asset.returned' } })).toBe(1);
  expect(await prisma.hrEmailOutbox.count({ where: { organizationId: f.org.id } })).toBe(2);
});
it('updates only authenticated organization settings with an audit, rejects invalid input, and safely repeats the upsert', async () => {
  const foreign = await fixture(), f = await fixture();
  const settings = form({ companyName: 'Updated synthetic organization', defaultCurrency: 'ngn', timezone: 'Africa/Lagos', workingDays: 'MONDAY', contactEmail: 'support@example.test', contactPhone: '+12025550142', address: 'Synthetic test address', organizationId: foreign.org.id });
  const invalid = form(Object.fromEntries(settings) as Record<string, string>); invalid.set('contactEmail', 'invalid');
  await expect(updateOrganizationSettingsAction(invalid)).rejects.toThrow();
  expect(await prisma.hrOrganizationSetting.count({ where: { organizationId: f.org.id } })).toBe(0);
  await updateOrganizationSettingsAction(settings); await updateOrganizationSettingsAction(settings);
  expect(await prisma.hrOrganizationSetting.count({ where: { organizationId: f.org.id } })).toBe(5);
  expect((await prisma.hrOrganization.findUniqueOrThrow({ where: { id: f.org.id } })).defaultCurrency).toBe('NGN');
  expect((await prisma.hrOrganization.findUniqueOrThrow({ where: { id: foreign.org.id } })).name).toBe('Synthetic operations tenant');
  expect(await prisma.hrAuditEvent.count({ where: { organizationId: f.org.id, action: 'hr.organization.settings.updated' } })).toBe(2);
});
it('suspends and reactivates an eligible same-tenant user while denying self and foreign-user operations', async () => {
  const foreign = await fixture(), f = await fixture();
  await expect(suspendHrUserAction(form({ userId: foreign.users[1].id }))).rejects.toThrow();
  await expect(suspendHrUserAction(form({ userId: f.users[0].id }))).rejects.toThrow('current account');
  await suspendHrUserAction(form({ userId: f.users[1].id }));
  expect((await prisma.hrUser.findUniqueOrThrow({ where: { id: f.users[1].id } })).status).toBe('SUSPENDED');
  await reactivateHrUserAction(form({ userId: f.users[1].id }));
  // This synthetic user has no password; reactivation correctly requires invitation.
  expect((await prisma.hrUser.findUniqueOrThrow({ where: { id: f.users[1].id } })).status).toBe('INVITED');
  await expect(reactivateHrUserAction(form({ userId: f.users[1].id }))).rejects.toThrow();
  expect(await prisma.hrAuditEvent.count({ where: { entityId: f.users[1].id } })).toBe(2);
});
it('creates a probation case, rejects invalid periods and foreign employees, and safely repeats without extra cases or audits', async () => {
  const foreign = await fixture(), f = await fixture();
  const probation = (employeeId: string, scheduledEndAt = '2027-03-01') => form({ employeeId, startedAt: '2026-12-01', scheduledEndAt, objectives: 'Synthetic probation objectives' });
  await expect(createProbationAction(probation(foreign.employee.id))).rejects.toThrow();
  await expect(createProbationAction(probation(f.employee.id, '2026-11-01'))).rejects.toThrow('end after');
  await createProbationAction(probation(f.employee.id)); await createProbationAction(probation(f.employee.id));
  expect(await prisma.hrProbationCase.count({ where: { organizationId: f.org.id } })).toBe(1);
  expect(await prisma.hrAuditEvent.count({ where: { organizationId: f.org.id, action: 'hr.probation.created' } })).toBe(1);
});
it('creates a leave type and versioned policy with tenant, validation and duplicate-date safeguards', async () => {
  const foreign = await fixture(); await createLeaveTypeAction(form({ code: 'annual', name: 'Synthetic annual leave', unit: 'DAYS', paid: 'on' }));
  const foreignType = await prisma.hrLeaveType.findFirstOrThrow({ where: { organizationId: foreign.org.id } });
  const f = await fixture(); await expect(createLeaveTypeAction(form({ code: 'bad code', name: 'Invalid', unit: 'DAYS' }))).rejects.toThrow();
  await createLeaveTypeAction(form({ code: 'annual', name: 'Synthetic annual leave', unit: 'DAYS', paid: 'on' }));
  const type = await prisma.hrLeaveType.findFirstOrThrow({ where: { organizationId: f.org.id } });
  const policy = (leaveTypeId: string) => form({ leaveTypeId, name: 'Synthetic annual policy', entitlement: '20', accrualFrequency: 'NONE', minimumNoticeDays: '0', probationMonths: '0', effectiveFrom: '2026-01-01', timezone: 'Africa/Lagos', requiresApproval: 'on' });
  await expect(createLeavePolicyAction(policy(foreignType.id))).rejects.toThrow();
  await createLeavePolicyAction(policy(type.id)); await expect(createLeavePolicyAction(policy(type.id))).rejects.toThrow('after the latest version');
  expect(await prisma.hrLeavePolicy.count({ where: { organizationId: f.org.id } })).toBe(1);
  expect(await prisma.hrAuditEvent.count({ where: { organizationId: f.org.id, action: 'hr.leave.policy.version.created' } })).toBe(1);
});
it('creates a tenant-bound organization legal entity and rejects invalid codes and duplicate records atomically', async () => {
  const foreign = await fixture(), f = await fixture();
  const legalEntity = (code: string) => form({ kind: 'legal-entity', code, name: 'Synthetic legal entity', countryCode: 'NG', currency: 'NGN', timezone: 'Africa/Lagos', organizationId: foreign.org.id });
  await expect(createOrganizationRecordAction(legalEntity('bad code'))).rejects.toThrow();
  await createOrganizationRecordAction(legalEntity(' legal ')); await expect(createOrganizationRecordAction(legalEntity('LEGAL'))).rejects.toThrow();
  expect(await prisma.hrLegalEntity.count({ where: { organizationId: f.org.id } })).toBe(1);
  expect(await prisma.hrLegalEntity.count({ where: { organizationId: foreign.org.id } })).toBe(0);
  expect(await prisma.hrAuditEvent.count({ where: { organizationId: f.org.id } })).toBe(1);
});
it('records exactly one receipt audit for simultaneous and repeated acknowledgements', async () => {
  const f = await fixture(), issued = await issue(f), suffix = crypto.randomBytes(5).toString('hex'), fn = `l2_receipt_${suffix}`, trigger = `l2_receipt_trigger_${suffix}`;
  await prisma.$executeRawUnsafe(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id = '${issued.assignment.id}' THEN PERFORM pg_sleep(0.15); END IF; RETURN NEW; END $$`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER ${trigger} BEFORE UPDATE ON "HrAssetAssignment" FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
  try {
    const results = await Promise.allSettled([acknowledgeAssetAction(form({ assignmentId: issued.assignment.id })), acknowledgeAssetAction(form({ assignmentId: issued.assignment.id }))]);
    expect(results.map(r => r.status === 'fulfilled' ? 'fulfilled' : String(r.reason))).toEqual(['fulfilled', 'fulfilled']);
    expect(await prisma.hrAuditEvent.count({ where: { entityId: issued.assignment.id, action: 'hr.asset.receipt.acknowledged' } })).toBe(1);
    await acknowledgeAssetAction(form({ assignmentId: issued.assignment.id }));
    expect(await prisma.hrAuditEvent.count({ where: { entityId: issued.assignment.id, action: 'hr.asset.receipt.acknowledged' } })).toBe(1);
    await createHrSession((await fixture()).users[0].id);
    await expect(acknowledgeAssetAction(form({ assignmentId: issued.assignment.id }))).rejects.toThrow();
  } finally { await prisma.$executeRawUnsafe(`DROP TRIGGER ${trigger} ON "HrAssetAssignment"`); await prisma.$executeRawUnsafe(`DROP FUNCTION ${fn}()`); }
});
it('configures and revokes hiring membership, rejecting foreign users and invalid permissions', async () => {
  const foreign = await fixture(), f = await fixture(); await createHiringTeamAction(form({ name: 'Synthetic hiring team' }));
  const team = await prisma.hrHiringTeam.findFirstOrThrow({ where: { organizationId: f.org.id } });
  const membership = (userId: string, permissions = 'application.view') => form({ hiringTeamId: team.id, userId, permissions });
  await expect(addHiringTeamMemberAction(membership(foreign.users[0].id))).rejects.toThrow();
  await expect(addHiringTeamMemberAction(membership(f.users[1].id, 'payroll.run'))).rejects.toThrow('valid Hiring Team');
  await addHiringTeamMemberAction(membership(f.users[1].id)); await addHiringTeamMemberAction(membership(f.users[1].id));
  const member = await prisma.hrHiringTeamMember.findUniqueOrThrow({ where: { hiringTeamId_userId: { hiringTeamId: team.id, userId: f.users[1].id } } });
  expect(await prisma.hrHiringTeamMemberPermission.count({ where: { memberId: member.id, revokedAt: null } })).toBe(1);
  await endHiringTeamMemberAction(form({ memberId: member.id, reason: 'Synthetic end membership' }));
  expect(await prisma.hrHiringTeamMemberPermission.count({ where: { memberId: member.id, revokedAt: null } })).toBe(0);
  expect(await prisma.hrAuditEvent.count({ where: { entityId: member.id, action: 'hr.recruitment.hiring_team.member_ended' } })).toBe(1);
});
it('rolls back hiring-team deactivation when audit persistence fails', async () => {
  const f = await fixture(); await createHiringTeamAction(form({ name: 'Synthetic atomic team' }));
  const team = await prisma.hrHiringTeam.findFirstOrThrow({ where: { organizationId: f.org.id } }), suffix = crypto.randomBytes(5).toString('hex'), fn = `l2_team_audit_${suffix}`, trigger = `l2_team_trigger_${suffix}`;
  await prisma.$executeRawUnsafe(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."organizationId" = '${f.org.id}' AND NEW.action = 'hr.recruitment.hiring_team.deactivated' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER ${trigger} BEFORE INSERT ON "HrAuditEvent" FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
  try {
    await expect(deactivateHiringTeamAction(form({ teamId: team.id, expectedVersion: String(team.version), reason: 'Synthetic deactivation' }))).rejects.toThrow();
    const actual = await prisma.hrHiringTeam.findUniqueOrThrow({ where: { id: team.id } }); expect(actual.status).toBe('ACTIVE'); expect(actual.version).toBe(team.version);
  } finally { await prisma.$executeRawUnsafe(`DROP TRIGGER ${trigger} ON "HrAuditEvent"`); await prisma.$executeRawUnsafe(`DROP FUNCTION ${fn}()`); }
  await deactivateHiringTeamAction(form({ teamId: team.id, expectedVersion: String(team.version), reason: 'Synthetic accepted deactivation' }));
  await expect(deactivateHiringTeamAction(form({ teamId: team.id, expectedVersion: String(team.version), reason: 'Synthetic duplicate' }))).rejects.toThrow('Reload');
  expect(await prisma.hrAuditEvent.count({ where: { entityId: team.id, action: 'hr.recruitment.hiring_team.deactivated' } })).toBe(1);
});
it('publishes, starts and approves an ALL workflow with distinct eligible users, idempotent start and tenant/context denials', async () => {
  const foreign = await fixture(), f = await fixture();
  const stages = JSON.stringify([{ key: 'review', name: 'Review', assigneeType: 'USERS', assigneeUserIds: f.users.slice(1).map(u => u.id), approvalMode: 'ALL' }]);
  const definitionForm = (s: string) => form({ key: 'synthetic-review', name: 'Synthetic review', module: 'HR', subjectType: 'SyntheticRequest', stages: s });
  await expect(publishWorkflowDefinitionAction(definitionForm(JSON.stringify([{ key: 'review', name: 'Review', assigneeType: 'USERS', assigneeUserIds: [foreign.users[0].id] }])))).rejects.toThrow('active user in this organization');
  await publishWorkflowDefinitionAction(definitionForm(stages));
  const definition = await prisma.hrWorkflowDefinition.findFirstOrThrow({ where: { organizationId: f.org.id } });
  const start = (context = '{}', employeeId = f.employee.id) => form({ definitionId: definition.id, subjectId: 'synthetic-1', context, subjectEmployeeId: employeeId });
  await expect(startWorkflowAction(start('{"bankAccount":"sensitive"}'))).rejects.toThrow('Sensitive');
  await expect(startWorkflowAction(start('{}', foreign.employee.id))).rejects.toThrow();
  await startWorkflowAction(start()); await startWorkflowAction(start());
  const instances = await prisma.hrWorkflowInstance.findMany({ where: { definitionId: definition.id }, include: { stageRuns: true } }); expect(instances).toHaveLength(1);
  const run = instances[0].stageRuns[0], decision = form({ stageRunId: run.id, decision: 'APPROVED', reason: 'Synthetic approval' });
  await expect(decideWorkflowStageAction(decision)).rejects.toThrow('not an approver');
  await createHrSession(f.users[1].id); await decideWorkflowStageAction(decision); await expect(decideWorkflowStageAction(decision)).rejects.toThrow();
  expect((await prisma.hrWorkflowInstance.findUniqueOrThrow({ where: { id: instances[0].id } })).status).toBe('ACTIVE');
  await createHrSession(f.users[2].id); await decideWorkflowStageAction(decision);
  expect((await prisma.hrWorkflowInstance.findUniqueOrThrow({ where: { id: instances[0].id } })).status).toBe('APPROVED');
  expect(await prisma.hrWorkflowApproval.count({ where: { stageRunId: run.id } })).toBe(2);
  expect(await prisma.hrAuditEvent.count({ where: { organizationId: f.org.id, action: 'hr.workflow.approved' } })).toBe(2);
});
