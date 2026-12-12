import type { Prisma } from "@prisma/client";
import { appendHrAudit } from "../audit";
import { hasCurrentPrimaryAdminAuthority } from "../permissions/primary-admin";

type Scope = { organizationId: string; actorUserId: string };

export function eligibleCompanyOwnerAccount(organizationId: string): Prisma.HrUserWhereInput {
  return {
    organizationId, status: "ACTIVE", deletedAt: null, isPrimaryAdmin: true,
    mfaEnabled: true, mfaSecretEncrypted: { not: null },
    roles: { some: { revokedAt: null, role: {
      organizationId, key: "ADMIN", permissions: { some: { permission: { organizationId, key: "settings.manage" } } },
    } } },
  };
}

export class CompanyOwnerSetupError extends Error {}

export async function establishInitialCompanyOwner(tx: Prisma.TransactionClient, scope: Scope, reason: string) {
  // An unconfigured tenant has no owner row to lock. Serialize on its organization instead.
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "HrOrganization" WHERE id = ${scope.organizationId} FOR NO KEY UPDATE`;
  const currentAuthority = rows.length === 1 && await hasCurrentPrimaryAdminAuthority(tx, scope, "settings.manage");
  if (!currentAuthority || !await tx.hrUser.findFirst({
    where: { id: scope.actorUserId, ...eligibleCompanyOwnerAccount(scope.organizationId) }, select: { id: true },
  })) {
    throw new CompanyOwnerSetupError("Company owner setup requires an active primary administrator with settings permission and enrolled MFA.");
  }
  const existing = await tx.hrFinalHiringOwner.findUnique({ where: { organizationId: scope.organizationId }, select: { revision: true } });
  if (existing) throw new CompanyOwnerSetupError(`Company owner authority already exists at revision ${existing.revision}.`);

  const owner = await tx.hrFinalHiringOwner.create({
    data: { organizationId: scope.organizationId, userId: scope.actorUserId, revision: 1 },
  });
  await appendHrAudit(tx, {
    organizationId: scope.organizationId, actorUserId: scope.actorUserId, actorRole: "ADMIN",
    entityType: "HrFinalHiringOwner", entityId: scope.organizationId,
    action: "hr.recruitment.company_owner.established", reason,
    newValues: { ownerUserId: owner.userId, revision: owner.revision, establishedAt: owner.establishedAt.toISOString() },
  });
  return owner;
}
