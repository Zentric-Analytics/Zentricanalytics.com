import { describe, expect, it } from 'vitest';
import { resolveMonthlyPaymentDate } from '../src/lib/hr/payroll/unit9-limited-launch';
const calendar = { countryCode: 'NG' as const, timezone: 'Africa/Lagos' as const, versionId: 'synthetic-calendar', weekendDays: [0, 6], holidays: [] };
describe('payroll calendar boundaries', () => {
  it('uses the owner-approved February28 in every technically supported year, including leap years', () => {
    for (let year = 2000; year <= 2200; year++) {
      const expected = `${year}-02-28T00:00:00.000Z`;
      const result = resolveMonthlyPaymentDate(year, 2, calendar);
      expect(result.nominalPaymentDate.toISOString()).toBe(expected);
      expect(result.resolvedPaymentDate.toISOString()).toBe(expected);
      expect(result.rule).toBe('OWNER_APPROVED_FEBRUARY_28_FIXED');
      expect(result.calendarVersionId).toBe(calendar.versionId);
    }
  });
  it('does not move a Saturday or Sunday February28 even when it is a holiday', () => {
    for (const year of [2026, 2027]) {
      const result = resolveMonthlyPaymentDate(year, 2, { ...calendar, holidays: [`${year}-02-28`] });
      expect(result.resolvedPaymentDate.toISOString()).toBe(`${year}-02-28T00:00:00.000Z`);
    }
  });
  it('keeps technical bounds and frozen-calendar provenance mandatory', () => {
    for (const year of [1999, 2201, 2026.5, NaN]) expect(() => resolveMonthlyPaymentDate(year, 2, calendar)).toThrow('INVALID_PAYROLL_CALENDAR_PERIOD');
    expect(() => resolveMonthlyPaymentDate(2026, 2, { ...calendar, versionId: '' })).toThrow('frozen calendar');
  });
  it('rejects invalid periods and calendars without a business day', () => {
    for (const month of [0, 13, 1.5, NaN]) expect(() => resolveMonthlyPaymentDate(2026, month, calendar)).toThrow('INVALID_PAYROLL_CALENDAR_PERIOD');
    expect(() => resolveMonthlyPaymentDate(2026, 9, { ...calendar, weekendDays: [0,1,2,3,4,5,6] })).toThrow('INVALID_PAYROLL_BUSINESS_CALENDAR');
  });
  it('requires an approved rule rather than crossing the payroll month', () => {
    const holidays = Array.from({ length: 29 }, (_, i) => `2026-09-${String(i + 1).padStart(2, '0')}`);
    expect(() => resolveMonthlyPaymentDate(2026, 9, { ...calendar, holidays })).toThrow('PAYROLL_BUSINESS_DATE_RULE_REQUIRED');
  });
});
