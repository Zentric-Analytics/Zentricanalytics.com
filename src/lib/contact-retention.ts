/** ODR-004/005: jurisdictional policy planning; no deletion authority. */
import { addZonedCalendarMonths } from './zoned-calendar';
export type ContactRetentionRecord = {
  lifecycle: 'ACTIVE' | 'CLOSED' | 'UNKNOWN';
  closedAt: Date | null;
  lastHandledAt: Date | null;
  legalHold: boolean | null;
  investigation: boolean | null;
  jurisdictionCode?: string | null;
};
const valid = (value: Date | null): value is Date => value instanceof Date && Number.isFinite(value.getTime());

/** Calendar months with month-end clamping; never choose a legal period here. */
export function contactRetentionDeadline(anchor: Date, months: number, timezone: string) {
  if (!valid(anchor) || !Number.isInteger(months) || months < 1 || months > 120) throw new Error('INVALID_CONTACT_RETENTION_DATE');
  return addZonedCalendarMonths(anchor, months, timezone);
}

export function nextActiveContactReview(now: Date) {
  if (!valid(now)) throw new Error('INVALID_CONTACT_RETENTION_DATE');
  return new Date(now.getTime() + 30 * 86400000);
}

export type VerifiedContactRetentionPolicy = { id: string; jurisdictionCode: string; timezone: string; months: number; anchor: 'PURPOSE_COMPLETION' | 'LATER_HANDLING'; legalBasisRef: string; professionalVerificationRef: string; exceptionRef?: string | null };
export function planContactRetention(record: ContactRetentionRecord, now: Date, policy?: VerifiedContactRetentionPolicy) {
  if (!valid(now)) throw new Error('INVALID_CONTACT_RETENTION_DATE');
  const base = { policy: policy?.id ?? null, deletionPermitted: false as const, proposedExpiresAt: undefined as Date | undefined };
  if (record.legalHold || record.investigation) return { ...base, disposition: 'RETAIN_HOLD' as const };
  if (record.legalHold !== false || record.investigation !== false) return { ...base, disposition: 'REVIEW_UNKNOWN_HOLD_STATE' as const };
  if (record.lifecycle === 'ACTIVE') return { ...base, disposition: 'RETAIN_ACTIVE_REVIEW_REQUIRED' as const };
  if (!policy || !record.jurisdictionCode || record.jurisdictionCode !== policy.jurisdictionCode || !policy.legalBasisRef || !policy.professionalVerificationRef || (/^NG(?:-|$)/.test(policy.jurisdictionCode) && (policy.months > 6 || policy.anchor !== 'PURPOSE_COMPLETION') && !policy.exceptionRef)) return { ...base, disposition: 'REVIEW_APPLICABLE_LEGAL_POLICY' as const };
  if (record.lifecycle !== 'CLOSED' || !valid(record.closedAt) || !valid(record.lastHandledAt) || record.closedAt > now || record.lastHandledAt > now) return { ...base, disposition: 'REVIEW_MISSING_LIFECYCLE_PROVENANCE' as const };
  const anchor = policy.anchor === 'PURPOSE_COMPLETION' ? record.closedAt : new Date(Math.max(record.closedAt.getTime(), record.lastHandledAt.getTime()));
  let proposedExpiresAt: Date;
  try { proposedExpiresAt = contactRetentionDeadline(anchor, policy.months, policy.timezone); }
  catch { return { ...base, disposition: 'REVIEW_DATE_POLICY' as const }; }
  return { ...base, disposition: now >= proposedExpiresAt ? 'EXPIRED_LEGAL_AND_AUTHORITY_REVIEW_REQUIRED' as const : 'RETAIN_UNTIL_PROPOSED_DEADLINE' as const, proposedExpiresAt };
}
