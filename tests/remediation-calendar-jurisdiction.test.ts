import { expect, it } from 'vitest';
import { payrollLocalMidnight, resolvePayrollPaymentDate, type ApprovedPayrollCalendarPolicy, type PayrollHolidaySnapshot } from '../src/lib/hr/payroll/calendar-policy';
const policy: ApprovedPayrollCalendarPolicy = { organizationId: 'cm00000000000000000000001', legalEntityId: 'cm00000000000000000000002', payGroupId: 'cm00000000000000000000003', countryCode: 'NG', jurisdictionCode: 'NG', timezone: 'Africa/Lagos', holidayCalendarVersionId: 'cm00000000000000000000004', version: 1, minYear: 2000, maxYear: 2200, nominalDay: 29, adjustment: 'PRECEDING_BUSINESS_DAY', weekendDays: [0,6], ownerApprovalRef: 'synthetic:owner-policy', holidayJurisdictionCode: 'NG', preparedById: 'cm00000000000000000000005', approvedById: 'cm00000000000000000000006', approvedAt: '2025-01-01T00:00:00.000Z' };
const calendar: PayrollHolidaySnapshot = { organizationId: policy.organizationId, legalEntityId: policy.legalEntityId, countryCode: 'NG', jurisdictionCode: 'NG', timezone: 'Africa/Lagos', versionId: policy.holidayCalendarVersionId, weekendDays: [0,6], holidays: ['2026-02-28'] };
it('keeps Nigeria February28 in Lagos even on a weekend/holiday and separates the UTC instant', () => {
  const result = resolvePayrollPaymentDate(2026, 2, policy, calendar);
  expect(result.paymentLocalDate).toBe('2026-02-28');
  expect(result.nominalLocalDate).toBe('2026-02-28');
  expect(result.intendedPaymentAt.toISOString()).toBe('2026-02-27T23:00:00.000Z');
  expect(resolvePayrollPaymentDate(2028, 2, policy, { ...calendar, holidays: [] }).paymentLocalDate).toBe('2028-02-28');
});
it('uses another country own approved schedule/timezone/calendar without inheriting Nigeria February or holidays', () => {
  const foreign = { ...policy, countryCode: 'GB', jurisdictionCode: 'GB', holidayJurisdictionCode: 'GB', timezone: 'Europe/London', nominalDay: 15, adjustment: 'NONE' as const };
  const own = { ...calendar, countryCode: 'GB', jurisdictionCode: 'GB', timezone: 'Europe/London', holidays: [] };
  const result = resolvePayrollPaymentDate(2026, 2, foreign, own);
  expect(result.paymentLocalDate).toBe('2026-02-15'); expect(result.intendedPaymentAt.toISOString()).toBe('2026-02-15T00:00:00.000Z');
  expect(() => resolvePayrollPaymentDate(2026, 2, foreign, calendar)).toThrow('JURISDICTION_MISMATCH');
  expect(() => resolvePayrollPaymentDate(2026, 2, policy, own)).toThrow('JURISDICTION_MISMATCH');
});
it('requires approved scope, separate actors and exact holiday-version binding', () => {
  expect(() => resolvePayrollPaymentDate(2026, 2, { ...policy, approvedById: policy.preparedById }, calendar)).toThrow('INDEPENDENT_APPROVAL_REQUIRED');
  expect(() => resolvePayrollPaymentDate(1999, 2, policy, calendar)).toThrow('INVALID_PAYROLL_CALENDAR_PERIOD');
  expect(() => resolvePayrollPaymentDate(2026, 2, policy, { ...calendar, versionId: 'cm00000000000000000000009' })).toThrow('VERSION_MISMATCH');
  expect(() => resolvePayrollPaymentDate(2026, 2, { ...policy, timezone: 'UTC' }, { ...calendar, timezone: 'UTC' })).toThrow('NIGERIA_CALENDAR_BINDING_REQUIRED');
});
it('uses country-specific timezone offsets and rejects a nonexistent civil midnight', () => {
  expect(payrollLocalMidnight('2026-07-15', 'Europe/London').toISOString()).toBe('2026-07-14T23:00:00.000Z');
  expect(() => payrollLocalMidnight('2011-12-30', 'Pacific/Apia')).toThrow('LOCAL_MIDNIGHT_REVIEW_REQUIRED');
});
