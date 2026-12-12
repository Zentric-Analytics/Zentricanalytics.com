import type { Prisma } from "@prisma/client";
import { activeOn } from "../organization/record-input";
import { eligibleCompanyOwnerAccount } from "./company-owner";
import { usableWorksiteTimezone } from "./employment-start";

export async function readOrganizationRecruitmentReadiness(db: Prisma.TransactionClient, organizationId: string, now = new Date()) {
  const dated = { organizationId, ...activeOn(now) };
  const active = { organizationId, status: "ACTIVE" as const };
  const [eligiblePrimaryAdmins, owner, legalEntities, departments, worksites, positions] = await Promise.all([
    db.hrUser.count({ where: eligibleCompanyOwnerAccount(organizationId) }),
    db.hrFinalHiringOwner.findUnique({ where: { organizationId }, select: { userId: true, revision: true } }),
    db.hrLegalEntity.findMany({ where: dated, select: { id: true } }),
    db.hrDepartment.count({ where: active }),
    db.hrLocation.findMany({ where: { ...dated, legalEntity: dated }, select: { timezone: true } }),
    db.hrPosition.findMany({ where: { ...dated, department: active, lifecycleStatus: { in: ["OPEN", "PARTIALLY_FILLED"] } },
      select: { legalEntityId: true } }),
  ]);
  const entityIds = new Set<string | null>(legalEntities.map(entity => entity.id));
  const validWorksites = worksites.filter(site => usableWorksiteTimezone(site.timezone)).length;
  const ownerEligible = owner ? Boolean(await db.hrUser.findFirst({
    where: { id: owner.userId, organizationId, status: "ACTIVE", deletedAt: null, mfaEnabled: true, mfaSecretEncrypted: { not: null } },
    select: { id: true },
  })) : false;
  return {
    eligiblePrimaryAdmins, ownerRevision: owner?.revision ?? null, ownerEligible, legalEntities: legalEntities.length, departments,
    validWorksites, invalidWorksiteTimezones: worksites.length - validWorksites,
    openPositions: positions.filter(position => entityIds.has(position.legalEntityId)).length,
  };
}
