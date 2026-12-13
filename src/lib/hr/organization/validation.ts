import type { HrPositionLifecycleStatus } from "@prisma/client";

export function positionOccupancyStatus(input: { activeCount: number; occupiedFte: number; headcountLimit: number; fullTimeEquivalent: number }): HrPositionLifecycleStatus {
  if (input.activeCount <= 0) return "OPEN";
  if (input.activeCount > input.headcountLimit || input.occupiedFte > input.fullTimeEquivalent) throw new Error("Position capacity would be exceeded.");
  return input.activeCount === input.headcountLimit || input.occupiedFte === input.fullTimeEquivalent ? "FILLED" : "PARTIALLY_FILLED";
}
