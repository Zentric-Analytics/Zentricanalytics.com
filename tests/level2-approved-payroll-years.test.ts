import { expect, it } from 'vitest';
import { resolvePayrollPaymentDate, type ApprovedPayrollCalendarPolicy, type PayrollHolidaySnapshot } from '../src/lib/hr/payroll/calendar-policy';
const id = (letter: string) => 'c' + letter.repeat(24);
// Synthetic entity, users and holiday version. ODR-006 approves the Nigerian
// year scope, not this fixture's identities or a real holiday-calendar version.
const policy: ApprovedPayrollCalendarPolicy = {
  organizationId: id('a'), legalEntityId: id('b'), payGroupId: id('c'),
  countryCode: 'NG', jurisdictionCode: 'NG', holidayJurisdictionCode: 'NG',
  timezone: 'Africa/Lagos', holidayCalendarVersionId: id('d'), version: 1,
  minYear: 2026, maxYear: 2035, nominalDay: 29, adjustment: 'PRECEDING_BUSINESS_DAY', weekendDays: [0, 6],
  ownerApprovalRef: 'ODR-006:SYNTHETIC-IDENTITIES-ONLY', preparedById: id('e'), approvedById: id('f'), approvedAt: '2026-12-01T00:00:00Z',
};
const calendar: PayrollHolidaySnapshot = {
  organizationId: policy.organizationId, legalEntityId: policy.legalEntityId,
  countryCode: 'NG', jurisdictionCode: 'NG', timezone: 'Africa/Lagos',
  versionId: policy.holidayCalendarVersionId, weekendDays: [0, 6],
  holidays: Array.from({ length: 10 }, (_, n) => `${2026 + n}-02-28`),
};
it.each(Array.from({ length: 10 }, (_, n) => 2026 + n))('preserves February 28 in approved Nigerian year %i, including leap/weekend/synthetic holiday cases', year => {
  const result = resolvePayrollPaymentDate(year, 2, policy, calendar);
  expect(result.paymentLocalDate).toBe(`${year}-02-28`);
  expect(result.intendedPaymentAt.toISOString()).toBe(`${year}-02-27T23:00:00.000Z`);
});
it.each([2025, 2036])('rejects Nigerian year %i outside the owner-approved configuration', year => {
  expect(() => resolvePayrollPaymentDate(year, 2, policy, calendar)).toThrow('INVALID_PAYROLL_CALENDAR_PERIOD');
});
it('can extend a synthetic version through configuration data while preserving the prior version and independent approval', () => {
  // Mechanism test only: this is not owner approval to extend real payroll.
  const hypothetical = { ...policy, version: 2, maxYear: 2036, ownerApprovalRef: 'SYNTHETIC-EXTENSION-NOT-LIVE-APPROVAL' };
  expect(resolvePayrollPaymentDate(2036, 2, hypothetical, calendar).paymentLocalDate).toBe('2036-02-28');
  expect(policy.maxYear).toBe(2035);
  expect(() => resolvePayrollPaymentDate(2036, 2, policy, calendar)).toThrow('INVALID_PAYROLL_CALENDAR_PERIOD');
  expect(() => resolvePayrollPaymentDate(2036, 2, { ...hypothetical, approvedById: hypothetical.preparedById }, calendar)).toThrow('INDEPENDENT_APPROVAL_REQUIRED');
});
it('keeps another country on its own year range, timezone and schedule', () => {
  const foreignPolicy: ApprovedPayrollCalendarPolicy = { ...policy, countryCode: 'GB', jurisdictionCode: 'GB', holidayJurisdictionCode: 'GB', timezone: 'Europe/London', legalEntityId: id('g'), payGroupId: id('h'), holidayCalendarVersionId: id('i'), minYear: 2040, maxYear: 2041, nominalDay: 15, adjustment: 'NONE', ownerApprovalRef: 'SYNTHETIC-GB-POLICY-ONLY' };
  const foreignCalendar = { ...calendar, legalEntityId: foreignPolicy.legalEntityId, countryCode: 'GB', jurisdictionCode: 'GB', timezone: 'Europe/London', versionId: foreignPolicy.holidayCalendarVersionId, holidays: [] };
  expect(resolvePayrollPaymentDate(2040, 2, foreignPolicy, foreignCalendar).paymentLocalDate).toBe('2040-02-15');
  expect(() => resolvePayrollPaymentDate(2026, 2, foreignPolicy, foreignCalendar)).toThrow('INVALID_PAYROLL_CALENDAR_PERIOD');
  expect(() => resolvePayrollPaymentDate(2030, 2, policy, foreignCalendar)).toThrow('JURISDICTION_MISMATCH');
});
