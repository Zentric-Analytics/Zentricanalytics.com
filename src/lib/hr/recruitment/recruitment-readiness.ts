import type { Prisma } from "@prisma/client";
import { eligibleCompanyOwnerAccount } from "./company-owner";

export async function readOrganizationRecruitmentReadiness(db: Prisma.TransactionClient, organizationId: string) {
  const [eligiblePrimaryAdmins, owner] = await Promise.all([
    db.hrUser.count({ where: eligibleCompanyOwnerAccount(organizationId) }),
    db.hrFinalHiringOwner.findUnique({ where: { organizationId }, select: { userId: true, revision: true } }),
  ]);
  const ownerEligible = owner ? Boolean(await db.hrUser.findFirst({
    where: { id: owner.userId, organizationId, status: "ACTIVE", deletedAt: null, mfaEnabled: true, mfaSecretEncrypted: { not: null } },
    select: { id: true },
  })) : false;
  return { eligiblePrimaryAdmins, ownerRevision: owner?.revision ?? null, ownerEligible };
}
