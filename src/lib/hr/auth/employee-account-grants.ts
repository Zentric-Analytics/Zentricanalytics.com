import type { Prisma } from "@prisma/client";
import { lockHrAccountEligibility } from "@/lib/hr/recruitment/hr-authority-lock";
import { hasCurrentPrimaryAdminAuthority } from "@/lib/hr/permissions/primary-admin";

type Capability = "INVITATION_ISSUE" | "INVITATION_REVOKE" | "INVITATION_ARCHIVE" | "MAILBOX_VERIFY" | "MFA_RESET";
type Scope = {
  organizationId: string;
  actorUserId: string;
  targetUserId?: string;
  targetEmployeeId?: string;
  targetInvitationId?: string;
};

export async function findEmployeeAccountGrant(
  db: Prisma.TransactionClient,
  input: Scope,
  capability: Capability,
  now = new Date(),
) {
  if ((capability === "MFA_RESET" && !input.targetUserId) ||
      (capability === "INVITATION_ARCHIVE" && !input.targetInvitationId)) return null;
  const base = capability === "MFA_RESET" || capability === "MAILBOX_VERIFY" ? "user.update" : "user.invite";
  const actor = await db.hrUserRole.findFirst({ where: {
    userId: input.actorUserId, revokedAt: null, user: { organizationId: input.organizationId, status: "ACTIVE" },
    role: {
      organizationId: input.organizationId, key: { in: capability === "MFA_RESET" ? ["ADMIN"] : ["ADMIN", "HR_ADMIN"] },
      permissions: { some: { permission: { organizationId: input.organizationId, key: base } } },
    },
  }, select: { id: true } });
  if (!actor) return null;
  const owner = await db.hrFinalHiringOwner.findUnique({ where: { organizationId: input.organizationId }, select: { userId: true } });
  if (!owner) return null;
  return db.hrEmployeeAccountGrant.findFirst({
    where: {
      organizationId: input.organizationId, actorUserId: input.actorUserId, capability, revokedAt: null, approvedById: owner.userId,
      approvalReference: { not: "" }, effectiveFrom: { lte: now }, expiresAt: { gt: now },
      AND: [
        capability === "MFA_RESET" ? { targetUserId: input.targetUserId } : { OR: [{ targetUserId: null }, { targetUserId: input.targetUserId ?? "" }] },
        { OR: [{ targetEmployeeId: null }, { targetEmployeeId: input.targetEmployeeId ?? "" }] },
        capability === "INVITATION_ARCHIVE" ? { targetInvitationId: input.targetInvitationId } : { OR: [{ targetInvitationId: null }, { targetInvitationId: input.targetInvitationId ?? "" }] },
      ],
    },
    orderBy: [{ expiresAt: "desc" }, { id: "asc" }],
  });
}

export async function requireEmployeeAccountGrant(tx: Prisma.TransactionClient, input: Scope, capability: Capability) {
  await lockHrAccountEligibility(tx, input.organizationId, input.actorUserId);
  if (await hasCurrentPrimaryAdminAuthority(tx, input, capability === "MFA_RESET" || capability === "MAILBOX_VERIFY" ? "user.update" : "user.invite")) {
    if (capability === "MFA_RESET" && input.targetUserId === input.actorUserId) {
      throw new Error("Use account security to manage your own MFA.");
    }
    return { id: null, approvalReference: null, authority: "PRIMARY_ADMIN" as const };
  }
  const grant = await findEmployeeAccountGrant(tx, input, capability);
  if (!grant) throw new Error("This action requires a current, approved account-security grant for the target.");
  await tx.$queryRaw`SELECT "id" FROM "HrEmployeeAccountGrant" WHERE "id" = ${grant.id}
    AND "organizationId" = ${input.organizationId} FOR SHARE`;
  const current = await findEmployeeAccountGrant(tx, input, capability);
  if (!current || current.id !== grant.id) throw new Error("Account-security authorization changed. Reload and try again.");
  return { ...current, authority: "APPROVED_GRANT" as const };
}
