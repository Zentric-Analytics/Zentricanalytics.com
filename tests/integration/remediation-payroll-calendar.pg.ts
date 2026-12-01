import crypto from 'node:crypto';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
const requestState = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (key: string) => requestState.cookies.has(key) ? { value: requestState.cookies.get(key)! } : undefined, set: (key: string, value: string) => requestState.cookies.set(key, value) }), headers: async () => new Headers() }));
import { prisma } from '../../src/lib/prisma';
import { createHrSession } from '../../src/lib/hr/auth/session';
import { sealHrCredential } from '../../src/lib/hr/auth/crypto';
import { preparePayrollCalendarPolicy, approvePayrollCalendarPolicy, createGovernedPayrollCalendarPeriod } from '../../src/lib/hr/payroll/calendar-governance';
import { createUnit9Run } from '../../src/lib/hr/payroll/unit9-service';
import { assertOfficialPayrollCandidateCertified } from '../../src/lib/hr/payroll/unit9-candidate-certification';

afterEach(() => { requestState.cookies.clear(); });
afterAll(async () => { await prisma.$disconnect(); });
async function as(id: string) { requestState.cookies.clear(); await createHrSession(id); }
it('persists approved country-specific periods, separates Nigeria exceptions, binds actual run creation and retains certification gates', async () => {
  const target = new URL(process.env.DATABASE_URL!);
  expect([process.env.APP_ENV, target.hostname, target.port, target.pathname]).toEqual(['test', '127.0.0.1', '55439', '/za_mission_20261130']);
  const run = crypto.randomUUID();
  const org = await prisma.hrOrganization.create({ data: { slug: `calendar-${run}`, name: 'Synthetic calendar governance' } });
  const role = await prisma.hrRole.create({ data: { organizationId: org.id, key: 'PAYROLL_ADMIN', name: 'Synthetic payroll calendar authority' } });
  const permission = await prisma.hrPermission.create({ data: { organizationId: org.id, key: 'payroll.rules.manage' } });
  await prisma.hrRolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
  async function user(name: string) {
    const user = await prisma.hrUser.create({ data: { organizationId: org.id, email: `${name}-${run}@example.test`, status: 'ACTIVE', mfaEnabled: true, mfaSecretEncrypted: sealHrCredential('JBSWY3DPEHPK3PXP') } });
    await prisma.hrUserRole.create({ data: { userId: user.id, roleId: role.id } }); return user;
  }
  const preparer = await user('preparer'), approver = await user('approver');
  async function country(code: string, timezone: string, nominalDay: number) {
    const entity = await prisma.hrLegalEntity.create({ data: { organizationId: org.id, code, name: `Synthetic ${code} entity`, countryCode: code, defaultCurrency: code === 'NG' ? 'NGN' : 'GBP', timezone, effectiveFrom: new Date('2020-01-01Z') } });
    const jurisdiction = await prisma.hrPayrollJurisdiction.create({ data: { organizationId: org.id, code, name: `Synthetic ${code} jurisdiction`, currency: entity.defaultCurrency } });
    const group = await prisma.hrPayrollPayGroup.create({ data: { organizationId: org.id, code, name: `Synthetic ${code} pay group`, workerType: 'SALARIED', jurisdictionId: jurisdiction.id, currency: entity.defaultCurrency, timezone } });
    const calendar = await prisma.hrHolidayCalendar.create({ data: { organizationId: org.id, code, name: `Synthetic ${code} holiday calendar` } });
    const version = await prisma.hrHolidayCalendarVersion.create({ data: { holidayCalendarId: calendar.id, version: 1, timezone, effectiveFrom: new Date('2025-01-01Z'), publishedAt: new Date('2025-01-01Z'), createdById: preparer.id, occurrences: { create: [{ code: 'SYNTHETIC_FIXTURE_ONLY', name: 'Synthetic exception, not an asserted national holiday', localDate: new Date('2027-02-28Z') }] } } });
    const rules = await prisma.hrPayrollJurisdictionVersion.create({ data: { organizationId: org.id, jurisdictionId: jurisdiction.id, version: 1, ruleManifest: { candidateVersion: 'NG-CANDIDATE-2026.5', certification: 'NOT_CERTIFIED' }, ruleHash: `synthetic-${code}-${run}`, engineVersion: 'synthetic-not-certified', effectiveFrom: new Date('2025-01-01Z'), correlationId: crypto.randomUUID() } });
    return { entity, group, version, rules, proposal: { organizationId: org.id, legalEntityId: entity.id, payGroupId: group.id, countryCode: code, jurisdictionCode: code, timezone, holidayCalendarVersionId: version.id, version: 1, minYear: 2027, maxYear: 2028, nominalDay, adjustment: code === 'NG' ? 'PRECEDING_BUSINESS_DAY' as const : 'NONE' as const, weekendDays: [0,6], ownerApprovalRef: 'synthetic:approved-calendar-fixture', holidayJurisdictionCode: code } };
  }
  const ng = await country('NG', 'Africa/Lagos', 29), gb = await country('GB', 'Europe/London', 15);
  await as(preparer.id);
  const ngReview = await preparePayrollCalendarPolicy(ng.proposal);
  await expect(approvePayrollCalendarPolicy(ngReview.id)).rejects.toThrow('AUTHORITY_REQUIRED');
  const gbReview = await preparePayrollCalendarPolicy(gb.proposal);
  await as(approver.id); await approvePayrollCalendarPolicy(ngReview.id); await approvePayrollCalendarPolicy(gbReview.id);
  const timing = { policyVersion: 1, year: 2027, month: 2, startsAt: new Date('2027-02-01T00:00Z'), endsAt: new Date('2027-02-28T22:00Z'), cutoffAt: new Date('2027-02-20Z'), freezeAt: new Date('2027-02-21Z'), calculationOpensAt: new Date('2027-02-22Z'), approvalDueAt: new Date('2027-02-25Z'), accountingDate: new Date('2027-02-28Z') };
  const ngPeriod = await createGovernedPayrollCalendarPeriod({ ...timing, legalEntityId: ng.entity.id, payGroupId: ng.group.id, periodKey: `NG-2027-02-${run}` });
  const gbPeriod = await createGovernedPayrollCalendarPeriod({ ...timing, legalEntityId: gb.entity.id, payGroupId: gb.group.id, periodKey: `GB-2027-02-${run}` });
  expect(ngPeriod.intendedPaymentAt.toISOString()).toBe('2027-02-27T23:00:00.000Z');
  expect(ngPeriod.paymentDateRule).toBe('OWNER_APPROVED_FEBRUARY_28_FIXED:v1');
  expect(ngPeriod.timezone).toBe('Africa/Lagos'); expect(ngPeriod.paymentCalendarVersionId).toBe(ng.version.id);
  expect(gbPeriod.intendedPaymentAt.toISOString()).toBe('2027-02-15T00:00:00.000Z');
  expect(gbPeriod.paymentCalendarVersionId).toBe(gb.version.id);
  await expect(preparePayrollCalendarPolicy({ ...ng.proposal, version: 2, holidayCalendarVersionId: gb.version.id })).rejects.toThrow('JURISDICTION_MISMATCH');
  await expect(createGovernedPayrollCalendarPeriod({ ...timing, legalEntityId: gb.entity.id, payGroupId: ng.group.id, periodKey: 'synthetic-mismatched-binding' })).rejects.toThrow();
  const actor = { organizationId: org.id, userId: approver.id, role: 'PAYROLL_ADMIN' };
  await expect(createUnit9Run(prisma, actor, { payGroupId: gb.group.id, calendarPeriodId: gbPeriod.id, jurisdictionVersionId: ng.rules.id, idempotencyKey: `mixed-${run}` })).rejects.toThrow('references are invalid');
  const draft = await createUnit9Run(prisma, actor, { payGroupId: ng.group.id, calendarPeriodId: ngPeriod.id, jurisdictionVersionId: ng.rules.id, idempotencyKey: `valid-draft-${run}` });
  expect(draft.status).toBe('DRAFT'); expect(draft.finalizedAt).toBeNull();
  await expect(prisma.$transaction(tx => assertOfficialPayrollCandidateCertified(tx, org.id, draft.id))).rejects.toThrow('PAYROLL_CANDIDATE_');
  await prisma.hrPayrollCalendarPeriod.update({ where: { id: ngPeriod.id }, data: { intendedPaymentAt: new Date('2027-03-01Z') } });
  await expect(createUnit9Run(prisma, actor, { payGroupId: ng.group.id, calendarPeriodId: ngPeriod.id, jurisdictionVersionId: ng.rules.id, sequence: 2, idempotencyKey: `tampered-${run}` })).rejects.toThrow('PROVENANCE_REQUIRED');
  expect(await prisma.hrPayrollAuthoritativeRun.count({ where: { organizationId: org.id } })).toBe(1);
  expect(await prisma.hrAuditEvent.count({ where: { organizationId: org.id, action: 'payroll.calendar.approved' } })).toBe(2);
});
