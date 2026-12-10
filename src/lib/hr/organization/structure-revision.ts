import type { Prisma } from "@prisma/client";
import { OrganizationInputError } from "./form-result";

export async function recordStructureRevision(tx: Prisma.TransactionClient, input: {
  organizationId: string;
  entityType: string;
  entityId: string;
  actorUserId: string;
  date: Date;
  previous: Prisma.InputJsonObject;
  current: Prisma.InputJsonObject;
}) {
  const { organizationId, entityType, entityId, actorUserId, date, previous, current } = input;
  const identity = { organizationId, entityType, entityId };
  const latest = await tx.hrOrganizationStructureRevision.findFirst({ where: identity, orderBy: { version: "desc" } });
  if (latest && latest.effectiveFrom >= date) throw new OrganizationInputError("reason", "A revision already exists at this time. Try again.");
  if (latest && !latest.effectiveTo) await tx.hrOrganizationStructureRevision.update({ where: { id: latest.id }, data: { effectiveTo: date } });
  await tx.hrOrganizationStructureRevision.create({ data: { ...identity, version: (latest?.version ?? 0) + 1, payload: { previous, current }, effectiveFrom: date, createdById: actorUserId } });
}
