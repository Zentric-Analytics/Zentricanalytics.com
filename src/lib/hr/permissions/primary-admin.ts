import type { Prisma } from "@prisma/client";
import type { HrPermissionKey } from "./catalog";
import { privilegedMfaRequired } from "./mfa-policy";

export function isPrimaryAdministrator(user: { isPrimaryAdmin: boolean; roles: readonly string[] }) {
  return user.isPrimaryAdmin && user.roles.includes("ADMIN");
}

/** Recheck and hold the account, canonical role and permission grants until the decision commits. */
export async function hasCurrentPrimaryAdminAuthority(
  tx: Prisma.TransactionClient,
  { organizationId, actorUserId }: { organizationId: string; actorUserId: string },
  permission: HrPermissionKey,
) {
  const requireMfa = privilegedMfaRequired({ roles: ["ADMIN"], user: { mfaEnabled: false } });
  const grants = await tx.$queryRaw<{ authorized: boolean }[]>`
    SELECT true AS authorized FROM "HrUser" u
    JOIN "HrUserRole" ur ON ur."userId" = u.id
    JOIN "HrRole" r ON r.id = ur."roleId" AND r."organizationId" = u."organizationId"
    JOIN "HrRolePermission" rp ON rp."roleId" = r.id
    JOIN "HrPermission" p ON p.id = rp."permissionId" AND p."organizationId" = u."organizationId"
    WHERE u.id = ${actorUserId} AND u."organizationId" = ${organizationId}
      AND u.status = 'ACTIVE' AND u."deletedAt" IS NULL AND u."isPrimaryAdmin" AND (NOT ${requireMfa} OR u."mfaEnabled")
      AND ur."revokedAt" IS NULL AND r.key = 'ADMIN' AND p.key = ${permission}
    FOR SHARE OF u, ur, r, rp, p`;
  return grants.some(grant => grant.authorized === true);
}

export async function canAuthorizeFinalHiring(
  tx: Prisma.TransactionClient,
  actor: { organizationId: string; actorUserId: string },
) {
  if (!(await hasCurrentPrimaryAdminAuthority(tx, actor, "recruitment.admin"))) return false;
  return Boolean(await tx.hrUser.findFirst({
    where: { id: actor.actorUserId, organizationId: actor.organizationId, deletedAt: null,
      mfaEnabled: true, mfaSecretEncrypted: { not: null } },
    select: { id: true },
  }));
}
