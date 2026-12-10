import type { Prisma } from "@prisma/client";
import type { z } from "zod";
import { OrganizationInputError } from "./form-result";
import { wouldCreateHierarchyCycle } from "./validation";
import type { hierarchyKind } from "./record-input";

type HierarchyKind = z.infer<typeof hierarchyKind>;
type HierarchyRecord = {
  id: string;
  parentId: string | null;
  scopeId: string;
  status: string;
  effectiveFrom: Date;
  effectiveTo: Date | null;
};
const select = { id: true, status: true, effectiveFrom: true, effectiveTo: true } as const;

export async function readHierarchy(tx: Prisma.TransactionClient, organizationId: string, kind: HierarchyKind): Promise<HierarchyRecord[]> {
  const where = { organizationId };
  switch (kind) {
    case "business-unit":
      return (await tx.hrBusinessUnit.findMany({ where, select: { ...select, parentBusinessUnitId: true, legalEntityId: true } }))
        .map(row => ({ ...row, parentId: row.parentBusinessUnitId, scopeId: row.legalEntityId }));
    case "division":
      return (await tx.hrDivision.findMany({ where, select: { ...select, parentDivisionId: true, businessUnitId: true } }))
        .map(row => ({ ...row, parentId: row.parentDivisionId, scopeId: row.businessUnitId }));
    case "location":
      return (await tx.hrLocation.findMany({ where, select: { ...select, parentLocationId: true, legalEntityId: true } }))
        .map(row => ({ ...row, parentId: row.parentLocationId, scopeId: row.legalEntityId }));
    case "cost-center":
      return (await tx.hrCostCenter.findMany({ where, select: { ...select, parentCostCenterId: true, legalEntityId: true } }))
        .map(row => ({ ...row, parentId: row.parentCostCenterId, scopeId: row.legalEntityId }));
  }
}

export function validateParent(records: HierarchyRecord[], input: { id?: string; parentId?: string | null; scopeId: string; date: Date }) {
  if (!input.parentId) return;
  const parent = records.find(record => record.id === input.parentId);
  if (!parent || parent.scopeId !== input.scopeId || parent.status !== "ACTIVE" ||
      parent.effectiveFrom > input.date || (parent.effectiveTo && parent.effectiveTo <= input.date)) {
    throw new OrganizationInputError("parentId", "Select an active parent in the same organizational scope for this effective date.");
  }
  if (input.id && wouldCreateHierarchyCycle(records, input.id, input.parentId)) {
    throw new OrganizationInputError("parentId", "This parent would create a circular hierarchy.");
  }
}
