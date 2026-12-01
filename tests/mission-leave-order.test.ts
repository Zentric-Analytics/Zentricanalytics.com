import { describe, expect, it } from 'vitest';
import { currentLeaveStatus, displayLeaveStatus } from '../src/lib/hr/leave/transition-order';
const at = new Date('2026-11-30T12:00:00Z');
describe('immutable leave transition ordering', () => {
  it('uses database append order when cancellation events share a timestamp', () => {
    expect(currentLeaveStatus([
      { toStatus: 'CANCELLED', appendOrder: 2n, createdAt: at },
      { toStatus: 'CANCELLATION_PENDING', appendOrder: 1n, createdAt: at },
    ], 'UNDER_REVIEW')).toBe('CANCELLED');
  });
  it('refuses ambiguous historical ties without inventing their order', () => {
    const rows = [{ toStatus: 'CANCELLATION_PENDING' as const, appendOrder: null, createdAt: at }, { toStatus: 'CANCELLED' as const, appendOrder: null, createdAt: at }];
    expect(() => currentLeaveStatus(rows, 'UNDER_REVIEW')).toThrow('RECONCILIATION_REQUIRED');
    expect(displayLeaveStatus(rows, 'UNDER_REVIEW')).toBe('Reconciliation required');
  });
  it('preserves unambiguous historical state and empty-history fallback', () => {
    expect(currentLeaveStatus([{ toStatus: 'APPROVED', appendOrder: null, createdAt: at }], 'UNDER_REVIEW')).toBe('APPROVED');
    expect(currentLeaveStatus([], 'UNDER_REVIEW')).toBe('UNDER_REVIEW');
  });
});
