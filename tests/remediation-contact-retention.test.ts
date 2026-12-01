import { expect, it } from 'vitest';
import { contactRetentionDeadline, planContactRetention, nextActiveContactReview, type ContactRetentionRecord, type VerifiedContactRetentionPolicy } from '../src/lib/contact-retention';
const record: ContactRetentionRecord = { lifecycle: 'CLOSED', closedAt: new Date('2025-01-31T12:34:56Z'), lastHandledAt: new Date('2025-01-30Z'), legalHold: false, investigation: false, jurisdictionCode: 'GB' };
const policy: VerifiedContactRetentionPolicy = { id: 'synthetic-qualified-policy', jurisdictionCode: 'GB', timezone: 'UTC', months: 12, anchor: 'LATER_HANDLING', legalBasisRef: 'synthetic:legal-review', professionalVerificationRef: 'synthetic:qualified-reviewer' };
it('plans12calendar months from the later closure/handling timestamp with an exact boundary', () => {
  expect(planContactRetention(record, new Date('2026-01-31T12:34:55.999Z'), policy).disposition).toBe('RETAIN_UNTIL_PROPOSED_DEADLINE');
  expect(planContactRetention(record, new Date('2026-01-31T12:34:56Z'), policy).disposition).toBe('EXPIRED_LEGAL_AND_AUTHORITY_REVIEW_REQUIRED');
  const result = planContactRetention({ ...record, lastHandledAt: new Date('2025-03-01Z') }, new Date('2026-02-01Z'), policy);
  expect(result.proposedExpiresAt?.toISOString()).toBe('2026-03-01T00:00:00.000Z');
  expect(result.deletionPermitted).toBe(false);
});
it('clamps leap-day anniversaries and preserves the UTC instant of other dates', () => {
  expect(contactRetentionDeadline(new Date('2024-02-29T23:59:59.123Z'), 12, 'UTC').toISOString()).toBe('2025-02-28T23:59:59.123Z');
  expect(contactRetentionDeadline(new Date('2025-12-31T11:00Z'), 12, 'UTC').toISOString()).toBe('2026-12-31T11:00:00.000Z');
});
it.each([{ legalHold: true }, { investigation: true }, { legalHold: null }, { investigation: null }, { lifecycle: 'ACTIVE' as const }, { lifecycle: 'UNKNOWN' as const }, { closedAt: null }, { lastHandledAt: null }, { closedAt: new Date('2029-01-01Z') }, { lastHandledAt: new Date(NaN) }])('retains or requires review rather than deleting an unsafe record', override => {
  const result = planContactRetention({ ...record, ...override }, new Date('2026-12-01Z'), policy);
  expect(result.deletionPermitted).toBe(false);
  expect(result.disposition).not.toBe('EXPIRED_LEGAL_AND_AUTHORITY_REVIEW_REQUIRED');
});
it('rejects invalid planning timestamps', () => {
  expect(() => planContactRetention(record, new Date(NaN))).toThrow('INVALID_CONTACT_RETENTION_DATE');
  expect(() => contactRetentionDeadline(new Date(NaN), 6, 'UTC')).toThrow('INVALID_CONTACT_RETENTION_DATE');
});
it('isolates Nigeria six-month purpose completion from another jurisdiction and internal review dates', () => {
  const nigeria = { ...policy, id: 'synthetic-ng', jurisdictionCode: 'NG', timezone: 'Africa/Lagos', months: 6, anchor: 'PURPOSE_COMPLETION' as const };
  const result = planContactRetention({ ...record, jurisdictionCode: 'NG', lastHandledAt: new Date('2025-07-01Z') }, new Date('2025-08-01Z'), nigeria);
  expect(result.proposedExpiresAt?.toISOString()).toBe('2025-07-31T12:34:56.000Z');
  expect(planContactRetention({ ...record, jurisdictionCode: 'NG' }, new Date('2026-01-01Z'), policy).disposition).toBe('REVIEW_APPLICABLE_LEGAL_POLICY');
  expect(planContactRetention({ ...record, jurisdictionCode: 'NG' }, new Date('2026-01-01Z'), { ...nigeria, months: 12 }).disposition).toBe('REVIEW_APPLICABLE_LEGAL_POLICY');
  expect(planContactRetention(record, new Date('2026-01-01Z')).disposition).toBe('REVIEW_APPLICABLE_LEGAL_POLICY');
  expect(nextActiveContactReview(new Date('2026-01-31T10:00Z')).toISOString()).toBe('2026-03-02T10:00:00.000Z');
});
it('clamps calendar months in the professionally selected timezone rather than the UTC month', () => {
  expect(contactRetentionDeadline(new Date('2026-08-30T23:30:00.000Z'), 6, 'Africa/Lagos').toISOString()).toBe('2027-02-27T23:30:00.000Z');
  expect(contactRetentionDeadline(new Date('2026-08-30T23:30:00.000Z'), 6, 'UTC').toISOString()).toBe('2027-02-28T23:30:00.000Z');
});
it('requires review when a qualified timezone produces a nonexistent target local time', () => {
  const closedAt = new Date('2026-02-08T07:30:00.000Z');
  const plan = planContactRetention({ ...record, jurisdictionCode: 'US-NY', closedAt, lastHandledAt: closedAt }, new Date('2026-04-01Z'), { ...policy, jurisdictionCode: 'US-NY', timezone: 'America/New_York', months: 1, anchor: 'PURPOSE_COMPLETION' });
  expect(plan.disposition).toBe('REVIEW_DATE_POLICY'); expect(plan.deletionPermitted).toBe(false);
});

