import { Prisma } from '@prisma/client';
import { unexpiredAssignmentAt } from '../supervisors/scope';

/** New placements are open-ended, so capacity must hold at every later start
 * boundary, not just now or the sum of mutually exclusive future reservations. */
export function assertPlacementCapacity(input: {
  startsAt: Date;
  endsAt?: Date | null;
  fte: number;
  headcountLimit: number;
  fullTimeEquivalent: Prisma.Decimal;
  reservations: Array<{ effectiveFrom: Date; effectiveTo: Date | null; fte: Prisma.Decimal }>;
}) {
  if (input.endsAt && input.endsAt <= input.startsAt) throw new Error('Placement end must be after its start.');
  const points = [...new Set([input.startsAt.getTime(), ...input.reservations.map(row => row.effectiveFrom.getTime()).filter(time => time > input.startsAt.getTime() && (!input.endsAt || time < input.endsAt.getTime()))])];
  for (const point of points) {
    const present = input.reservations.filter(row => row.effectiveFrom.getTime() <= point && (!row.effectiveTo || row.effectiveTo.getTime() > point));
    const fte = present.reduce((sum, row) => sum.add(row.fte), new Prisma.Decimal(input.fte));
    if (present.length + 1 > input.headcountLimit || fte.gt(input.fullTimeEquivalent)) throw new Error('This assignment would exceed the approved position capacity.');
  }
}

/** Call within the writer's serializable transaction, before creating a row. */
export async function assertStoredPlacementCapacity(tx: Prisma.TransactionClient, input: {
  organizationId: string;
  position: { id: string; headcountLimit: number; fullTimeEquivalent: Prisma.Decimal };
  startsAt: Date;
  endsAt?: Date | null;
  fte: number;
  excludeAssignmentId?: string;
}) {
  const reservations = await tx.hrEmployeeAssignment.findMany({
    where: { organizationId: input.organizationId, positionId: input.position.id, ...unexpiredAssignmentAt(input.startsAt), ...(input.excludeAssignmentId ? { id: { not: input.excludeAssignmentId } } : {}) },
    select: { effectiveFrom: true, effectiveTo: true, fte: true },
  });
  assertPlacementCapacity({ ...input, headcountLimit: input.position.headcountLimit, fullTimeEquivalent: input.position.fullTimeEquivalent, reservations });
}
