import { z } from 'zod';
import { zonedDateTime } from '@/lib/zoned-calendar';
import { nigeriaMonthlyCalendarRule } from './nigeria-calendar-policy';

const ref = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{2,159}$/);
export const payrollCalendarProposal = z.object({
  organizationId: z.string().cuid(), legalEntityId: z.string().cuid(), payGroupId: z.string().cuid(),
  countryCode: z.string().regex(/^[A-Z]{2}$/), jurisdictionCode: z.string().min(2).max(80),
  timezone: z.string().min(3).max(80), holidayCalendarVersionId: z.string().cuid(),
  version: z.number().int().positive(), minYear: z.number().int().min(1).max(9999), maxYear: z.number().int().min(1).max(9999),
  nominalDay: z.number().int().min(1).max(31), adjustment: z.enum(['NONE', 'PRECEDING_BUSINESS_DAY']),
  weekendDays: z.array(z.number().int().min(0).max(6)).max(6).refine(days => new Set(days).size === days.length),
  ownerApprovalRef: ref, holidayJurisdictionCode: z.string().min(2).max(80),
}).strict().refine(p => p.minYear <= p.maxYear && p.holidayJurisdictionCode === p.jurisdictionCode, 'PAYROLL_CALENDAR_POLICY_SCOPE_INVALID');
export type PayrollCalendarProposal = z.infer<typeof payrollCalendarProposal>;
export type ApprovedPayrollCalendarPolicy = PayrollCalendarProposal & { preparedById: string; approvedById: string; approvedAt: string };
export type PayrollHolidaySnapshot = { organizationId: string; legalEntityId: string; countryCode: string; jurisdictionCode: string; timezone: string; versionId: string; weekendDays: number[]; holidays: string[] };

function date(year: number, month: number, day: number) {
  const value = new Date(0); value.setUTCFullYear(year, month - 1, day); value.setUTCHours(0, 0, 0, 0); return value;
}
const key = (value: Date) => value.toISOString().slice(0, 10);

/** Resolve a civil midnight; reject ambiguous/nonexistent local times. */
export function payrollLocalMidnight(localDate: string, timezone: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(localDate)) throw new Error('INVALID_PAYROLL_LOCAL_DATE');
  const target = new Date(`${localDate}T00:00:00.000Z`);
  if (!Number.isFinite(target.getTime()) || key(target) !== localDate) throw new Error('INVALID_PAYROLL_LOCAL_DATE');
  try {
    return zonedDateTime({ year: target.getUTCFullYear(), month: target.getUTCMonth() + 1, day: target.getUTCDate(), hour: 0, minute: 0, second: 0, millisecond: 0 }, timezone);
  } catch { throw new Error('PAYROLL_LOCAL_MIDNIGHT_REVIEW_REQUIRED'); }
}

export function resolvePayrollPaymentDate(year: number, month: number, policy: ApprovedPayrollCalendarPolicy, calendar: PayrollHolidaySnapshot) {
  const checked = payrollCalendarProposal.parse(Object.fromEntries(Object.entries(policy).filter(([name]) => !['preparedById', 'approvedById', 'approvedAt'].includes(name))));
  if (!policy.preparedById || !policy.approvedById || policy.preparedById === policy.approvedById || !Number.isFinite(Date.parse(policy.approvedAt))) throw new Error('PAYROLL_CALENDAR_INDEPENDENT_APPROVAL_REQUIRED');
  for (const field of ['organizationId', 'legalEntityId', 'countryCode', 'jurisdictionCode', 'timezone'] as const) if (checked[field] !== calendar[field]) throw new Error('PAYROLL_CALENDAR_JURISDICTION_MISMATCH');
  if (calendar.versionId !== checked.holidayCalendarVersionId) throw new Error('PAYROLL_CALENDAR_VERSION_MISMATCH');
  if (JSON.stringify([...calendar.weekendDays].sort()) !== JSON.stringify([...checked.weekendDays].sort())) throw new Error('PAYROLL_CALENDAR_VERSION_MISMATCH');
  if (!Number.isInteger(year) || year < checked.minYear || year > checked.maxYear || !Number.isInteger(month) || month < 1 || month > 12) throw new Error('INVALID_PAYROLL_CALENDAR_PERIOD');
  if (!Array.isArray(calendar.weekendDays) || calendar.weekendDays.some(day => !Number.isInteger(day) || day < 0 || day > 6) || new Set(calendar.weekendDays).size === 7 || !Array.isArray(calendar.holidays) || calendar.holidays.length > 1000 || calendar.holidays.some(day => !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0,10) !== day)) throw new Error('INVALID_PAYROLL_BUSINESS_CALENDAR');
  // Country registration dispatches to an isolated module. Unregistered countries
  // use only their explicit approved configuration, never Nigerian defaults.
  const countryResolvers = { NG: nigeriaMonthlyCalendarRule };
  const resolver = countryResolvers[checked.countryCode as keyof typeof countryResolvers];
  const rule = resolver ? resolver({ ...checked, month }) : { nominalDay: checked.nominalDay, adjustment: checked.adjustment, rule: 'JURISDICTION_APPROVED_MONTHLY' };
  const nominal = date(year, month, rule.nominalDay);
  if (nominal.getUTCMonth() !== month - 1) throw new Error('PAYROLL_NOMINAL_DATE_RULE_REQUIRED');
  const resolved = new Date(nominal), holidays = new Set(calendar.holidays);
  if (rule.adjustment === 'PRECEDING_BUSINESS_DAY') while (calendar.weekendDays.includes(resolved.getUTCDay()) || holidays.has(key(resolved))) {
    resolved.setUTCDate(resolved.getUTCDate() - 1);
    if (resolved.getUTCMonth() !== month - 1) throw new Error('PAYROLL_BUSINESS_DATE_RULE_REQUIRED');
  }
  return { nominalLocalDate: key(nominal), paymentLocalDate: key(resolved), nominalPaymentAt: payrollLocalMidnight(key(nominal), checked.timezone), intendedPaymentAt: payrollLocalMidnight(key(resolved), checked.timezone), timezone: checked.timezone, calendarVersionId: calendar.versionId, policyVersion: checked.version, rule: rule.rule };
}
