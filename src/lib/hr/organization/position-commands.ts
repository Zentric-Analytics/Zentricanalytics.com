import type { Prisma } from "@prisma/client";
import { positionOccupancyStatus } from "./validation";
import { activeAssignmentAt } from '../supervisors/scope';

type CommandContext = { organizationId: string; actorUserId: string; actorRole?: string };

export async function reconcilePositionOccupancy(tx: Prisma.TransactionClient, context: CommandContext, positionId: string) {
  const position = await tx.hrPosition.findFirstOrThrow({ where: { id: positionId, organizationId: context.organizationId } });
  const active = await tx.hrEmployeeAssignment.findMany({ where: { organizationId: context.organizationId, positionId, ...activeAssignmentAt(new Date()) }, select: { fte: true } });
  const next = positionOccupancyStatus({ activeCount: active.length, occupiedFte: active.reduce((sum, item) => sum + item.fte.toNumber(), 0), headcountLimit: position.headcountLimit, fullTimeEquivalent: position.fullTimeEquivalent.toNumber() });
  if (!["OPEN", "PARTIALLY_FILLED", "FILLED"].includes(position.lifecycleStatus)) {
    if (active.length) throw new Error("Only open positions can have active occupants.");
    return position.lifecycleStatus;
  }
  if (next !== position.lifecycleStatus) await tx.hrPosition.update({ where: { id: position.id }, data: { lifecycleStatus: next, version: { increment: 1 } } });
  return next;
}
