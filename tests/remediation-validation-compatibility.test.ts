import { expect, it } from 'vitest';
import { initialApplicationSchema, stage8AdminFinalDecisionSchema } from '../src/lib/hiring';

it('preserves actionable country, role and consent errors after the security upgrade', () => {
  const result = initialApplicationSchema.safeParse({ phoneCountryIso: 'invalid-country', role: 'invalid-role' });
  expect(result.success).toBe(false);
  if (result.success) throw new Error('Invalid application was admitted');
  const message = (field: string) => result.error.issues.find(issue => issue.path[0] === field)?.message;
  expect(message('phoneCountryIso')).toBe('Select a valid country.');
  expect(message('role')).toBe('Select the role you are applying for.');
  expect(message('privacyConsent')).toBe('Consent is required to process your application.');
  expect(message('signatureConsent')).toBe('Confirm your electronic signature.');
});
it('does not weaken final HR approval checklists while correction remains available', () => {
  expect(stage8AdminFinalDecisionSchema.safeParse({ applicationDbId: 'synthetic', action: 'finalize' }).success).toBe(false);
  expect(stage8AdminFinalDecisionSchema.safeParse({ applicationDbId: 'synthetic', action: 'correction', candidateFacingNote: 'Synthetic correction request.' }).success).toBe(true);
});
