import type { HrLeaveRequestLifecycleStatus, Prisma } from '@prisma/client';

export const leaveTransitionOrder: Prisma.HrLeaveTransitionOrderByWithRelationInput[] = [
  { appendOrder: { sort: 'desc', nulls: 'last' } },
  { createdAt: 'desc' },
];

type Transition = { toStatus: HrLeaveRequestLifecycleStatus; appendOrder: bigint | null; createdAt: Date };

/** Rows must be selected with leaveTransitionOrder and take >= 2. */
export function currentLeaveStatus(rows: Transition[], fallback: HrLeaveRequestLifecycleStatus): HrLeaveRequestLifecycleStatus {
  const latest = rows[0];
  if (!latest) return fallback;
  if (latest.appendOrder === null && rows[1]?.appendOrder === null && latest.createdAt.getTime() === rows[1].createdAt.getTime()) {
    throw new Error('LEAVE_TRANSITION_ORDER_RECONCILIATION_REQUIRED');
  }
  return latest.toStatus;
}

export function displayLeaveStatus(rows: Transition[], fallback: HrLeaveRequestLifecycleStatus): string {
  try { return currentLeaveStatus(rows, fallback); }
  catch (error) {
    if (error instanceof Error && error.message === 'LEAVE_TRANSITION_ORDER_RECONCILIATION_REQUIRED') return 'Reconciliation required';
    throw error;
  }
}
