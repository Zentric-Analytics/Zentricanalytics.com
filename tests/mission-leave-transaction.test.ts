import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';

const independent = vi.hoisted(() => vi.fn(() => { throw new Error('Independent commit forbidden'); }));
vi.mock('../src/lib/prisma', () => ({ prisma: { $transaction: independent } }));
import { cancelUnit5Leave, reserveUnit5Request, transitionUnit5Request } from '../src/lib/hr/leave/unit5-accounting';

function fixture(status: string) {
  const db = {
    hrLeaveRequestVersion: { findFirstOrThrow: vi.fn().mockResolvedValue({ id: 'version', correlationId: 'correlation', createdById: 'employee', segments: [], evidence: [], leavePolicy: { leaveType: {} } }) },
    hrLeaveTransition: { findMany: vi.fn().mockResolvedValue([{ toStatus: status, appendOrder: 1n, createdAt: new Date() }]), create: vi.fn().mockResolvedValue({}) },
    hrAuditEvent: { create: vi.fn().mockResolvedValue({}) },
  };
  return { db, tx: db as unknown as Prisma.TransactionClient };
}
beforeEach(() => { independent.mockClear(); });

describe('leave accounting joins the caller transaction', () => {
  it('writes rejection and audit through the supplied transaction without independently committing', async () => {
    const { db, tx } = fixture('UNDER_REVIEW');
    await expect(transitionUnit5Request({ organizationId: 'tenant', requestVersionId: 'version', from: 'UNDER_REVIEW', to: 'REJECTED', actorUserId: 'reviewer', idempotencyKey: 'reject' }, tx)).resolves.toMatchObject({ applied: true, status: 'REJECTED' });
    expect(db.hrLeaveRequestVersion.findFirstOrThrow).toHaveBeenCalledWith({ where: { id: 'version', organizationId: 'tenant' } });
    expect(db.hrLeaveTransition.create).toHaveBeenCalledOnce();
    expect(db.hrAuditEvent.create).toHaveBeenCalledOnce();
    expect(independent).not.toHaveBeenCalled();
  });
  it('propagates audit failure to the owner transaction', async () => {
    const { db, tx } = fixture('UNDER_REVIEW');
    db.hrAuditEvent.create.mockRejectedValueOnce(new Error('Audit unavailable'));
    await expect(transitionUnit5Request({ organizationId: 'tenant', requestVersionId: 'version', from: 'UNDER_REVIEW', to: 'REJECTED', actorUserId: 'reviewer', idempotencyKey: 'reject' }, tx)).rejects.toThrow('Audit unavailable');
    expect(independent).not.toHaveBeenCalled();
  });
  it('keeps repeated reservation and cancellation inside the owner transaction', async () => {
    const approved = fixture('APPROVED');
    await expect(reserveUnit5Request({ organizationId: 'tenant', requestVersionId: 'version', reviewerUserId: 'reviewer', idempotencyKey: 'approve' }, approved.tx)).resolves.toMatchObject({ applied: false, status: 'APPROVED' });
    const cancelled = fixture('CANCELLED');
    await expect(cancelUnit5Leave({ organizationId: 'tenant', requestVersionId: 'version', actorUserId: 'reviewer', reason: 'Synthetic cancellation', effectiveAt: new Date() }, cancelled.tx)).resolves.toMatchObject({ applied: false, status: 'CANCELLED' });
    expect(approved.db.hrLeaveTransition.create).not.toHaveBeenCalled();
    expect(cancelled.db.hrLeaveTransition.create).not.toHaveBeenCalled();
    expect(independent).not.toHaveBeenCalled();
  });
});
