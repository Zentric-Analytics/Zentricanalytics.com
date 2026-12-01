import crypto from 'node:crypto';
import { Prisma, type HrPayrollCalendarPeriod } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getAuthenticatedHrUser } from '@/lib/hr/auth/session';
import { appendHrAudit } from '@/lib/hr/audit';
import { payrollDigest } from './unit9-domain';
import { payrollCalendarProposal, resolvePayrollPaymentDate, type ApprovedPayrollCalendarPolicy, type PayrollCalendarProposal } from './calendar-policy';

type Tx = Prisma.TransactionClient;
const denied = () => new Error('PAYROLL_CALENDAR_AUTHORITY_REQUIRED');
const configKey = (entity: string, group: string, version: number) => `payroll-calendar:${entity}:${group}:v${version}`;
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('PAYROLL_CALENDAR_PROVENANCE_REQUIRED');
  return value as Record<string, unknown>;
}
function approved(value: unknown): ApprovedPayrollCalendarPolicy {
  const { preparedById, approvedById, approvedAt, ...proposal } = object(value);
  const metadata = z.object({ preparedById: z.string().cuid(), approvedById: z.string().cuid(), approvedAt: z.string().datetime() }).parse({ preparedById, approvedById, approvedAt });
  if (metadata.preparedById === metadata.approvedById || Date.parse(metadata.approvedAt) > Date.now()) throw denied();
  return { ...payrollCalendarProposal.parse(proposal), ...metadata };
}
async function authority<T>(task: (tx: Tx, actor: { organizationId: string; userId: string; roles: string[] }) => Promise<T>) {
  const auth = await getAuthenticatedHrUser();
  if (!auth) throw denied();
  return prisma.$transaction(async tx => {
    const user = await tx.hrUser.findFirst({ where: { id: auth.user.id, organizationId: auth.user.organizationId, status: 'ACTIVE', deletedAt: null, mfaEnabled: true, mfaSecretEncrypted: { not: null } }, include: { roles: { where: { revokedAt: null }, include: { role: { include: { permissions: { include: { permission: true } } } } } } } });
    const session = await tx.hrSession.findFirst({ where: { id: auth.sessionId, userId: auth.user.id, revokedAt: null, expiresAt: { gt: new Date() } }, select: { id: true } });
    const grants = user?.roles.filter(grant => grant.role.organizationId === user.organizationId) ?? [];
    if (!user || !session || !grants.some(grant => grant.role.permissions.some(({ permission }) => permission.organizationId === user.organizationId && permission.key === 'payroll.rules.manage'))) throw denied();
    return task(tx, { organizationId: user.organizationId, userId: user.id, roles: grants.map(grant => grant.role.key) });
  }, { isolationLevel: 'Serializable' });
}
async function bindings(tx: Tx, policy: PayrollCalendarProposal) {
  const [entity, group, holiday] = await Promise.all([
    tx.hrLegalEntity.findFirst({ where: { id: policy.legalEntityId, organizationId: policy.organizationId, status: 'ACTIVE' } }),
    tx.hrPayrollPayGroup.findFirst({ where: { id: policy.payGroupId, organizationId: policy.organizationId, status: 'ACTIVE' } }),
    tx.hrHolidayCalendarVersion.findFirst({ where: { id: policy.holidayCalendarVersionId, timezone: policy.timezone, publishedAt: { lte: new Date() }, holidayCalendar: { organizationId: policy.organizationId, status: 'ACTIVE' } }, include: { occurrences: true } }),
  ]);
  const jurisdiction = group ? await tx.hrPayrollJurisdiction.findFirst({ where: { id: group.jurisdictionId, organizationId: policy.organizationId, status: 'ACTIVE' } }) : null;
  if (!entity || !group || !holiday || !jurisdiction || entity.countryCode !== policy.countryCode || entity.timezone !== policy.timezone || group.timezone !== policy.timezone || jurisdiction.code !== policy.jurisdictionCode || group.frequency !== 'MONTHLY') throw new Error('PAYROLL_CALENDAR_JURISDICTION_MISMATCH');
  return { entity, group, holiday };
}

export async function preparePayrollCalendarPolicy(input: PayrollCalendarProposal) {
  const proposal = payrollCalendarProposal.parse(input);
  return authority(async (tx, actor) => {
    if (proposal.organizationId !== actor.organizationId) throw denied();
    await bindings(tx, proposal);
    const id = crypto.randomUUID();
    await tx.hrOrganizationSetting.create({ data: { organizationId: actor.organizationId, key: `payroll-calendar-review:${id}`, value: { ...proposal, preparedById: actor.userId } } });
    await appendHrAudit(tx, { organizationId: actor.organizationId, actorUserId: actor.userId, actorRole: actor.roles[0], entityType: 'PayrollCalendarPolicy', entityId: id, action: 'payroll.calendar.prepared', newValues: { legalEntityId: proposal.legalEntityId, payGroupId: proposal.payGroupId, countryCode: proposal.countryCode, version: proposal.version, ownerApprovalRef: proposal.ownerApprovalRef } });
    return { id };
  });
}

export async function approvePayrollCalendarPolicy(reviewId: string) {
  z.string().uuid().parse(reviewId);
  return authority(async (tx, actor) => {
    const review = await tx.hrOrganizationSetting.findUnique({ where: { organizationId_key: { organizationId: actor.organizationId, key: `payroll-calendar-review:${reviewId}` } } });
    const { preparedById, ...body } = object(review?.value);
    const proposal = payrollCalendarProposal.parse(body);
    if (proposal.organizationId !== actor.organizationId || typeof preparedById !== 'string' || preparedById === actor.userId) throw denied();
    const { holiday } = await bindings(tx, proposal);
    if (holiday.createdById === actor.userId || (proposal.countryCode === 'NG' && !actor.roles.includes('PAYROLL_ADMIN'))) throw denied();
    const policy: ApprovedPayrollCalendarPolicy = { ...proposal, preparedById, approvedById: actor.userId, approvedAt: new Date().toISOString() };
    // Resolve a representative period before recording an approved configuration.
    resolvePayrollPaymentDate(proposal.minYear, 2, policy, { organizationId: proposal.organizationId, legalEntityId: proposal.legalEntityId, countryCode: proposal.countryCode, jurisdictionCode: proposal.jurisdictionCode, timezone: proposal.timezone, versionId: holiday.id, weekendDays: proposal.weekendDays, holidays: holiday.occurrences.map(day => day.localDate.toISOString().slice(0,10)) });
    await tx.hrOrganizationSetting.create({ data: { organizationId: actor.organizationId, key: configKey(proposal.legalEntityId, proposal.payGroupId, proposal.version), value: policy } });
    await appendHrAudit(tx, { organizationId: actor.organizationId, actorUserId: actor.userId, actorRole: actor.roles[0], entityType: 'PayrollCalendarPolicy', entityId: reviewId, action: 'payroll.calendar.approved', newValues: { legalEntityId: proposal.legalEntityId, payGroupId: proposal.payGroupId, version: proposal.version, preparedById, countryCode: proposal.countryCode, holidayCalendarVersionId: holiday.id, ownerApprovalRef: proposal.ownerApprovalRef } });
    return { key: configKey(proposal.legalEntityId, proposal.payGroupId, proposal.version), version: proposal.version };
  });
}

function snapshot(period: HrPayrollCalendarPeriod) {
  return { id: period.id, organizationId: period.organizationId, payGroupId: period.payGroupId, periodKey: period.periodKey, startsAt: period.startsAt.toISOString(), endsAt: period.endsAt.toISOString(), cutoffAt: period.cutoffAt.toISOString(), freezeAt: period.freezeAt.toISOString(), calculationOpensAt: period.calculationOpensAt.toISOString(), approvalDueAt: period.approvalDueAt.toISOString(), intendedPaymentAt: period.intendedPaymentAt.toISOString(), nominalPaymentAt: period.nominalPaymentAt?.toISOString() ?? null, paymentCalendarVersionId: period.paymentCalendarVersionId, paymentDateRule: period.paymentDateRule, accountingDate: period.accountingDate.toISOString(), taxYear: period.taxYear, taxPeriod: period.taxPeriod, timezone: period.timezone };
}

export async function createGovernedPayrollCalendarPeriod(input: { legalEntityId: string; payGroupId: string; policyVersion: number; year: number; month: number; periodKey: string; startsAt: Date; endsAt: Date; cutoffAt: Date; freezeAt: Date; calculationOpensAt: Date; approvalDueAt: Date; accountingDate: Date }) {
  z.number().int().positive().parse(input.policyVersion); z.string().min(1).max(80).parse(input.periodKey);
  for (const value of [input.startsAt, input.endsAt, input.cutoffAt, input.freezeAt, input.calculationOpensAt, input.approvalDueAt, input.accountingDate]) z.date().parse(value);
  if (input.startsAt >= input.endsAt) throw new Error('INVALID_PAYROLL_CALENDAR_PERIOD');
  return authority(async (tx, actor) => {
    const key = configKey(input.legalEntityId, input.payGroupId, input.policyVersion);
    const record = await tx.hrOrganizationSetting.findUnique({ where: { organizationId_key: { organizationId: actor.organizationId, key } } });
    const policy = approved(record?.value);
    if (policy.organizationId !== actor.organizationId || policy.legalEntityId !== input.legalEntityId || policy.payGroupId !== input.payGroupId) throw denied();
    if (new Date(policy.approvedAt) > input.freezeAt) throw new Error('PAYROLL_CALENDAR_APPROVAL_AFTER_FREEZE');
    const { entity, holiday } = await bindings(tx, policy);
    const result = resolvePayrollPaymentDate(input.year, input.month, policy, { organizationId: actor.organizationId, legalEntityId: entity.id, countryCode: entity.countryCode, jurisdictionCode: policy.jurisdictionCode, timezone: policy.timezone, versionId: holiday.id, weekendDays: policy.weekendDays, holidays: holiday.occurrences.map(day => day.localDate.toISOString().slice(0,10)) });
    const civil = new Intl.DateTimeFormat('en-US', { timeZone: policy.timezone, year: 'numeric', month: 'numeric' });
    for (const instant of [input.startsAt, input.endsAt]) {
      const parts = Object.fromEntries(civil.formatToParts(instant).map(part => [part.type, part.value]));
      if (Number(parts.year) !== input.year || Number(parts.month) !== input.month) throw new Error('INVALID_PAYROLL_CALENDAR_PERIOD');
    }
    if (entity.effectiveFrom > input.startsAt || (entity.effectiveTo && entity.effectiveTo < input.endsAt) || holiday.effectiveFrom > result.intendedPaymentAt || (holiday.effectiveTo && holiday.effectiveTo <= result.intendedPaymentAt)) throw new Error('PAYROLL_CALENDAR_EFFECTIVE_SCOPE_REQUIRED');
    const period = await tx.hrPayrollCalendarPeriod.create({ data: { organizationId: actor.organizationId, payGroupId: policy.payGroupId, periodKey: input.periodKey, startsAt: input.startsAt, endsAt: input.endsAt, cutoffAt: input.cutoffAt, freezeAt: input.freezeAt, calculationOpensAt: input.calculationOpensAt, approvalDueAt: input.approvalDueAt, accountingDate: input.accountingDate, taxYear: input.year, taxPeriod: input.month, intendedPaymentAt: result.intendedPaymentAt, nominalPaymentAt: result.nominalPaymentAt, paymentCalendarVersionId: result.calendarVersionId, paymentDateRule: `${result.rule}:v${policy.version}`, timezone: result.timezone } });
    await tx.hrOrganizationSetting.create({ data: { organizationId: actor.organizationId, key: `payroll-calendar-period:${period.id}`, value: { configKey: key, legalEntityId: entity.id, policyHash: payrollDigest(policy), periodHash: payrollDigest(snapshot(period)) } } });
    await appendHrAudit(tx, { organizationId: actor.organizationId, actorUserId: actor.userId, actorRole: actor.roles[0], entityType: 'HrPayrollCalendarPeriod', entityId: period.id, action: 'payroll.calendar.period.created', newValues: { legalEntityId: entity.id, policyVersion: policy.version, countryCode: policy.countryCode, calendarVersionId: holiday.id, nominalLocalDate: result.nominalLocalDate, paymentLocalDate: result.paymentLocalDate, timezone: result.timezone, rule: result.rule } });
    return period;
  });
}

/** Applied at actual run creation; imported or altered periods require review. */
export async function assertGovernedPayrollCalendarPeriod(tx: Tx, organizationId: string, period: HrPayrollCalendarPeriod) {
  const record = await tx.hrOrganizationSetting.findUnique({ where: { organizationId_key: { organizationId, key: `payroll-calendar-period:${period.id}` } } });
  const binding = z.object({ configKey: z.string(), legalEntityId: z.string().cuid(), policyHash: z.string(), periodHash: z.string() }).strict().parse(record?.value);
  const config = await tx.hrOrganizationSetting.findUnique({ where: { organizationId_key: { organizationId, key: binding.configKey } } });
  const policy = approved(config?.value);
  if (period.organizationId !== organizationId || policy.organizationId !== organizationId || policy.legalEntityId !== binding.legalEntityId || policy.payGroupId !== period.payGroupId || payrollDigest(policy) !== binding.policyHash || payrollDigest(snapshot(period)) !== binding.periodHash) throw new Error('PAYROLL_CALENDAR_PROVENANCE_REQUIRED');
  const { entity, holiday } = await bindings(tx, policy);
  const result = resolvePayrollPaymentDate(period.taxYear, period.taxPeriod, policy, { organizationId, legalEntityId: entity.id, countryCode: entity.countryCode, jurisdictionCode: policy.jurisdictionCode, timezone: policy.timezone, versionId: holiday.id, weekendDays: policy.weekendDays, holidays: holiday.occurrences.map(day => day.localDate.toISOString().slice(0,10)) });
  if (result.intendedPaymentAt.getTime() !== period.intendedPaymentAt.getTime() || result.nominalPaymentAt.getTime() !== period.nominalPaymentAt?.getTime() || result.calendarVersionId !== period.paymentCalendarVersionId || period.paymentDateRule !== `${result.rule}:v${policy.version}`) throw new Error('PAYROLL_CALENDAR_PROVENANCE_REQUIRED');
}
