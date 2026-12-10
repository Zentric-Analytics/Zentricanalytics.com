import type { Prisma } from "@prisma/client";
import type { z } from "zod";
import type { placementFields } from "./record-input";
import { activeOn } from "./record-input";
import { OrganizationInputError } from "./form-result";

type WorkforcePlacement = { departmentId: string; teamId?: string };
type PositionPlacement = z.infer<z.ZodObject<typeof placementFields>>;

export async function assertDepartmentAndTeam(tx: Prisma.TransactionClient, organizationId: string, placement: WorkforcePlacement) {
  const department = await tx.hrDepartment.findFirst({ where: { id: placement.departmentId, organizationId, status: "ACTIVE" }, select: { id: true } });
  if (!department) throw new OrganizationInputError("departmentId", "Select an active department in your organization.");
  if (placement.teamId) {
    const team = await tx.hrTeam.findFirst({ where: { id: placement.teamId, departmentId: department.id, organizationId, status: "ACTIVE" }, select: { id: true } });
    if (!team) throw new OrganizationInputError("teamId", "Select an active team in the chosen department.");
  }
}

export async function assertPositionPlacement(tx: Prisma.TransactionClient, organizationId: string, date: Date, placement: PositionPlacement & WorkforcePlacement) {
  const dated = { organizationId, ...activeOn(date) };
  const active = { organizationId, status: "ACTIVE" as const };
  const select = { id: true } as const;
  const results = await Promise.all([
    tx.hrLegalEntity.findFirst({ where: { ...dated, id: placement.legalEntityId }, select }),
    tx.hrBusinessUnit.findFirst({ where: { ...dated, id: placement.businessUnitId, legalEntityId: placement.legalEntityId }, select }),
    tx.hrDivision.findFirst({ where: { ...dated, id: placement.divisionId, businessUnitId: placement.businessUnitId }, select }),
    tx.hrLocation.findFirst({ where: { ...dated, id: placement.locationId, legalEntityId: placement.legalEntityId }, select }),
    tx.hrCostCenter.findFirst({ where: { ...dated, id: placement.costCenterId, legalEntityId: placement.legalEntityId }, select }),
    tx.hrJobProfile.findFirst({ where: { ...active, id: placement.jobProfileId, jobFamily: active }, select }),
    tx.hrGrade.findFirst({ where: { ...active, id: placement.gradeId }, select }),
  ]);
  const instructions: [string, string][] = [
    ["legalEntityId", "Select a legal entity active on the position's effective date."],
    ["businessUnitId", "Select an effective business unit in the chosen legal entity."],
    ["divisionId", "Select an effective division in the chosen business unit."],
    ["locationId", "Select an effective location in the chosen legal entity."],
    ["costCenterId", "Select an effective cost center in the chosen legal entity."],
    ["jobProfileId", "Select an active job profile in an active job family."],
    ["gradeId", "Select an active grade in your organization."],
  ];
  const missing = results.findIndex(record => !record);
  if (missing >= 0) throw new OrganizationInputError(...instructions[missing]);
  await assertDepartmentAndTeam(tx, organizationId, placement);
}
