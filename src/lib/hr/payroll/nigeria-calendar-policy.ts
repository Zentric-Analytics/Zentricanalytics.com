/** Nigeria-specific business rules from ODR-003. No global default. */
export function nigeriaMonthlyCalendarRule(input: { countryCode: string; timezone: string; month: number; nominalDay?: number; adjustment?: string }) {
  if (input.countryCode !== 'NG' || input.timezone !== 'Africa/Lagos') throw new Error('NIGERIA_CALENDAR_BINDING_REQUIRED');
  if ((input.nominalDay !== undefined && input.nominalDay !== 29) || (input.adjustment !== undefined && input.adjustment !== 'PRECEDING_BUSINESS_DAY')) throw new Error('NIGERIA_CALENDAR_POLICY_CONFLICT');
  return input.month === 2
    ? { nominalDay: 28, adjustment: 'NONE' as const, rule: 'OWNER_APPROVED_FEBRUARY_28_FIXED' }
    : { nominalDay: 29, adjustment: 'PRECEDING_BUSINESS_DAY' as const, rule: 'IMMEDIATELY_PRECEDING_BUSINESS_DAY' };
}
