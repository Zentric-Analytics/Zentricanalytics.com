import { describe, expect, it } from 'vitest';
import { resolveMonthlyPaymentDate } from '../src/lib/hr/payroll/unit9-limited-launch';
const calendar = { versionId: 'synthetic-calendar', weekendDays: [0, 6], holidays: [] };
describe('payroll calendar boundaries', () => {
  it('refuses an absent nominal date instead of silently scheduling March payroll', () => {
    expect(() => resolveMonthlyPaymentDate(2026, 2, calendar)).toThrow('PAYROLL_NOMINAL_DATE_RULE_REQUIRED');
    expect(resolveMonthlyPaymentDate(2028, 2, calendar).nominalPaymentDate.toISOString()).toBe('2028-02-29T00:00:00.000Z');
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
