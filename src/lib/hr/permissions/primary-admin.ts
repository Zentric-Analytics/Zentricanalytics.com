import type { Prisma } from "@prisma/client";
import type { HrPermissionKey } from "./catalog";
import { privilegedMfaRequired } from "./mfa-policy";

export function isPrimaryAdministrator(user: { isPrimaryAdmin: boolean; roles: readonly string[] }) {
  return user.isPrimaryAdmin && user.roles.includes("ADMIN");
}

/**
 * Privileged HRMS sessions require both the enabled flag and its encrypted
 * authenticator secret. In local development and test, MFA remains optional
 * except for operations (such as final hiring) that enforce it explicitly.
 */
export function primaryAdminMfaSatisfied(user: { mfaEnabled: boolean; mfaSecretEncrypted?: string | null }) {
  const required = ["staging", "production"].includes(String(process.env.APP_ENV).toLowerCase());
  return !required || (user.mfaEnabled && Boolean(user.mfaSecretEncrypted));
}

/** Recheck and hold the protected account designation and canonical role until the decision commits.
 * The operation key documents the retained capability; the primary-admin
 * designation supplies authority without requiring an ordinary permission row.
 */
export async function hasCurrentPrimaryAdminAuthority(
  tx: Prisma.TransactionClient,
  { organizationId, actorUserId }: { organizationId: string; actorUserId: string },
  _permission: HrPermissionKey,
) {
  const requireMfa = privilegedMfaRequired({ roles: ["ADMIN"], user: { mfaEnabled: false } });
  const grants = await tx.$queryRaw<{ authorized: boolean }[]>`
    SELECT true AS authorized FROM "HrUser" u
    JOIN "HrUserRole" ur ON ur."userId" = u.id
    JOIN "HrRole" r ON r.id = ur."roleId" AND r."organizationId" = u."organizationId"
    WHERE u.id = ${actorUserId} AND u."organizationId" = ${organizationId}
      AND u.status = 'ACTIVE' AND u."deletedAt" IS NULL AND u."suspendedAt" IS NULL AND u."isPrimaryAdmin"
      AND (NOT ${requireMfa} OR (u."mfaEnabled" AND u."mfaSecretEncrypted" IS NOT NULL))
      AND ur."revokedAt" IS NULL AND r.key = 'ADMIN'
    FOR SHARE OF u, ur, r`;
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
