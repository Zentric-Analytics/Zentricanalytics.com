import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import { assertNoScheduleOverlap } from '../src/lib/hr/time/domain';
import { supervisedEmployeeIds, activeSupervisorForEmployee } from '../src/lib/hr/supervisors/scope';
import { applyWorkforceEvent } from '../src/lib/hr/workforce/commands';

function managerChangeFixture(graph: Array<{ supervisorEmployeeId: string; assignedEmployeeId: string }>, currentStart?: Date) {
  const now = new Date('2026-11-30T12:00:00Z');
  const current = currentStart ? [{ id: 'prior', effectiveFrom: currentStart }] : [];
  const db = {
    hrWorkforceEvent: { findFirstOrThrow: vi.fn().mockResolvedValue({ id: 'event', employeeId: 'employee', type: 'MANAGER_CHANGE', status: 'APPROVED', version: 1, requestedEffectiveAt: now, proposedSnapshot: { managerEmployeeId: 'manager' } }), updateMany: vi.fn().mockResolvedValue({ count: 1 }), update: vi.fn() },
    hrWorkforceEventExecutionAttempt: { count: vi.fn().mockResolvedValue(0), create: vi.fn().mockResolvedValue({ id: 'attempt' }), update: vi.fn() },
    hrEmployeeAssignment: { findFirst: vi.fn().mockResolvedValue({ id: 'assignment', position: {} }) },
    hrSupervisorAssignment: { findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn().mockResolvedValueOnce(graph).mockResolvedValueOnce(current), update: vi.fn(), create: vi.fn() },
    hrEmployee: { findFirstOrThrow: vi.fn().mockResolvedValue({ id: 'manager' }), findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 'employee' }) },
    hrAuditEvent: { create: vi.fn() },
  };
  return { db, run: () => applyWorkforceEvent(db as unknown as Prisma.TransactionClient, { organizationId: 'tenant', actorUserId: 'reviewer' }, 'event', now) };
}
describe('workforce effective boundaries', () => {
  it('rejects a workforce manager change that creates a transitive reporting cycle', async () => {
    const f = managerChangeFixture([{ supervisorEmployeeId: 'employee', assignedEmployeeId: 'middle' }, { supervisorEmployeeId: 'middle', assignedEmployeeId: 'manager' }]);
    await expect(f.run()).rejects.toThrow('reporting cycle');
    expect(f.db.hrSupervisorAssignment.create).not.toHaveBeenCalled();
    expect(f.db.hrSupervisorAssignment.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ organizationId: 'tenant', assignmentType: 'DIRECT_REPORT' }) }));
  });
  it('preserves standard supervisor capabilities for a valid workforce manager change', async () => {
    const f = managerChangeFixture([]);
    await f.run();
    expect(f.db.hrSupervisorAssignment.create).toHaveBeenCalledWith({ data: expect.objectContaining({ supervisorEmployeeId: 'manager', assignedEmployeeId: 'employee', capabilities: ['supervisor.read_team', 'supervisor.review_assigned'] }) });
  });
  it('refuses to overwrite a supervisor interval beginning at or after the proposed change', async () => {
    const f = managerChangeFixture([], new Date('2026-12-01T00:00:00Z'));
    await expect(f.run()).rejects.toThrow('begin after the current one');
    expect(f.db.hrSupervisorAssignment.update).not.toHaveBeenCalled();
    expect(f.db.hrSupervisorAssignment.create).not.toHaveBeenCalled();
  });
  it('rejects Saturday overnight overlap with the next Sunday but permits touching boundaries', () => {
    const saturday = { weekday: 6, startLocalMinute: 1320, endLocalMinute: 120, endDayOffset: 1, expectedMinutes: 240 };
    expect(() => assertNoScheduleOverlap([saturday, { weekday: 0, startLocalMinute: 60, endLocalMinute: 180, expectedMinutes: 120 }])).toThrow('week boundary');
    expect(assertNoScheduleOverlap([saturday, { weekday: 0, startLocalMinute: 120, endLocalMinute: 180, expectedMinutes: 60 }])).toHaveLength(2);
  });
  it('retains expiry and scope predicates together in both supervisor resolution queries', async () => {
    const now = new Date('2026-11-30T00:00:00Z');
    const employeeMany = vi.fn().mockResolvedValue([]); const supervisorMany = vi.fn().mockResolvedValue([{ assignmentType: 'DEPARTMENT', departmentScopeId: 'department', assignedEmployeeId: null, teamScopeId: null }]);
    const db = { hrSupervisorAssignment: { findMany: supervisorMany }, hrEmployee: { findMany: employeeMany }, hrEmployeeAssignment: { findFirst: vi.fn().mockResolvedValue({ departmentId: 'department' }) } };
    await supervisedEmployeeIds(db as unknown as Prisma.TransactionClient, { organizationId: 'tenant', supervisorEmployeeId: 'manager', now });
    expect(employeeMany.mock.calls[0][0].where).toMatchObject({
      organizationId: 'tenant',
      employmentAssignments: { some: { AND: [
        { effectiveFrom: { lte: now }, OR: [{ status: "ACTIVE", effectiveTo: null }, { status: { in: ["ACTIVE", "ENDED"] }, effectiveTo: { gt: now } }] },
        { OR: [{ departmentId: { in: ['department'] } }, { teamId: { in: [] } }] },
      ] } },
    });
    supervisorMany.mockResolvedValue([]);
    await activeSupervisorForEmployee(db as unknown as Prisma.TransactionClient, { organizationId: 'tenant', employeeId: 'employee', now });
    expect(supervisorMany.mock.calls[1][0].where).toMatchObject({ OR: [{ status: "ACTIVE", effectiveTo: null }, { status: { in: ["ACTIVE", "ENDED"] }, effectiveTo: { gt: now } }], AND: expect.any(Array) });
  });
});
