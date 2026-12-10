import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import { appendHrAudit } from "@/lib/hr/audit";
import { enqueueHrEmail } from "@/lib/hr/notifications/outbox";
import { processHrOutboxItem } from "@/lib/hr/notifications/worker";
import { createOpaqueToken, hashHrPassword, hashOpaqueToken, passwordMeetsPolicy, sealHrCredential } from "./crypto";
import { generateTotpSecret } from "./totp";
import { tokenCanBeConsumed } from "./tokens";
import { HrInvitationChangedError } from "./invitation-errors";
import { requireEmployeeAccountGrant } from "./employee-account-grants";
import { verifiedEmployeeMailbox } from "../recruitment/mailbox-proof";
import { requireFinalizedRecruitmentConversionAuthority } from "../recruitment/final-hiring";

export class HrInvitationAcceptanceError extends Error {
  constructor(public readonly code: "INVALID_TOKEN" | "PASSWORD_POLICY") {
    super(code === "PASSWORD_POLICY" ? "Password does not meet policy." : "Invitation is invalid or expired.");
    this.name = "HrInvitationAcceptanceError";
  }
}

export async function createHrInvitation(input: { organizationId: string; userId: string; createdById: string; recipient: string; replaceInvitationId?: string }, authorize?: (tx: Prisma.TransactionClient) => Promise<void>) {
  const invitation = await prisma.$transaction(async (tx) => {
    // Context-specific authority must remain locked through invitation/outbox commit.
    if (authorize) await authorize(tx);
    // Serialize sends for this account, including when no invitation exists yet.
    // Parameterized row locking avoids changing user data just to acquire a lock.
    await tx.$queryRaw`SELECT "id" FROM "HrUser" WHERE "id" = ${input.userId} AND "organizationId" = ${input.organizationId} FOR UPDATE`;
    const target = await tx.hrUser.findFirstOrThrow({ where: { id: input.userId, organizationId: input.organizationId }, include: { employee: true } });
    await requireEmployeeAccountGrant(tx, {
      organizationId: input.organizationId, actorUserId: input.createdById,
      targetUserId: target.id, targetEmployeeId: target.employee?.id, targetInvitationId: input.replaceInvitationId,
    }, "INVITATION_ISSUE");
    if (target.employee?.recruitmentApplicationId) {
      if (!(await verifiedEmployeeMailbox(tx, target.employee))) throw new Error("The company mailbox verification is no longer current.");
      await requireFinalizedRecruitmentConversionAuthority(tx, {
        organizationId: input.organizationId, applicationId: target.employee.recruitmentApplicationId, employeeId: target.employee.id,
      });
    }
    if (target.status !== "INVITED" || target.passwordHash) throw new Error("This account is not eligible for an invitation.");
    if (target.email.toLowerCase() !== input.recipient.trim().toLowerCase()) throw new Error("Invitation recipient does not match the account.");
    const latest = await tx.hrAccountInvitation.findFirst({ where: { organizationId: input.organizationId, userId: input.userId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
    if (input.replaceInvitationId) {
      // A second click from the same resend form cannot replace its replacement.
      if (!latest || latest.id !== input.replaceInvitationId || latest.usedAt ||
          (latest.status !== "ACTIVE" && latest.status !== "REVOKED")) throw new HrInvitationChangedError();
    } else if (latest) {
      if (latest.status !== "ACTIVE" || latest.usedAt || latest.expiresAt <= new Date()) throw new Error("The previous invitation is no longer usable. Request an explicit resend.");
      return { created: latest, outboxId: undefined, reused: true };
    }
    const rawToken = createOpaqueToken();
    const recipientName = target.employee ? `${target.employee.preferredName ?? target.employee.legalFirstName} ${target.employee.lastName}` : undefined;
    await tx.hrAccountInvitation.updateMany({ where: { organizationId: input.organizationId, userId: input.userId, status: "ACTIVE" }, data: { status: "REVOKED" } });
    const created = await tx.hrAccountInvitation.create({ data: { organizationId: input.organizationId, userId: input.userId, createdById: input.createdById, tokenHash: hashOpaqueToken(rawToken), expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000) } });
    const outbox = await enqueueHrEmail(tx, { organizationId: input.organizationId, recipient: input.recipient, template: "hr-account-invitation", recruitmentContext: Boolean(target.employee?.recruitmentApplicationId), subject: "Set up your Zentric HR account", payload: { invitationId: created.id, credentialEnvelope: sealHrCredential(rawToken), recipientName }, invitationId: created.id, messageExpiresAt: created.expiresAt, idempotencyKey: `hr-invitation:${created.id}` });
    await appendHrAudit(tx, { organizationId: input.organizationId, actorUserId: input.createdById, entityType: "HrUser", entityId: input.userId, action: "hr.user.invited" });
    return { created, outboxId: outbox?.id, reused: false };
  }, { isolationLevel: "ReadCommitted" });
  if (invitation.outboxId) {
    try {
      await processHrOutboxItem(invitation.outboxId, new Date(), input.organizationId);
    } catch {
      // The durable cron worker remains the fallback for infrastructure errors.
    }
  }
  return { invitation: invitation.created, reused: invitation.reused };
}

export async function consumeHrInvitation(rawToken: string, password: string) {
  if (!passwordMeetsPolicy(password)) throw new HrInvitationAcceptanceError("PASSWORD_POLICY");
  const tokenHash = hashOpaqueToken(rawToken);
  return prisma.$transaction(async (tx) => {
    const invitation = await tx.hrAccountInvitation.findUnique({ where: { tokenHash }, include: { user: { include: { employee: true } } } });
    if (!invitation || invitation.archivedAt || !tokenCanBeConsumed(invitation)) throw new HrInvitationAcceptanceError("INVALID_TOKEN");
    const now = new Date();
    if (invitation.user.employee?.recruitmentApplicationId && !(await verifiedEmployeeMailbox(tx, invitation.user.employee, now))) {
      throw new HrInvitationAcceptanceError("INVALID_TOKEN");
    }
    const claimed = await tx.hrAccountInvitation.updateMany({
      where: { id: invitation.id, organizationId: invitation.organizationId, status: "ACTIVE", usedAt: null, archivedAt: null, expiresAt: { gt: now } },
      data: { status: "USED", usedAt: now },
    });
    if (claimed.count !== 1) throw new HrInvitationAcceptanceError("INVALID_TOKEN");
    const user = await tx.hrUser.update({
      where: { id: invitation.userId },
      data: {
        passwordHash: await hashHrPassword(password),
        status: "ACTIVE",
        emailVerifiedAt: new Date(),
        mfaEnabled: false,
        mfaSecretEncrypted: sealHrCredential(generateTotpSecret()),
        mfaLastUsedStep: null,
      },
    });
    await appendHrAudit(tx, { organizationId: invitation.organizationId, actorUserId: invitation.userId, entityType: "HrUser", entityId: invitation.userId, action: "hr.invitation.consumed" });
    await appendHrAudit(tx, { organizationId: invitation.organizationId, actorUserId: invitation.userId, entityType: "HrUser", entityId: invitation.userId, action: "hr.auth.mfa.enrollment_started" });
    const employee = invitation.user.employee;
    await enqueueHrEmail(tx, { organizationId: invitation.organizationId, recipient: invitation.user.email, template: "hr-mfa-enrollment", subject: "Complete your Zentric HR security setup", payload: { recipientName: employee ? `${employee.preferredName ?? employee.legalFirstName} ${employee.lastName}` : undefined, href: "/hr/security" }, idempotencyKey: `hr-mfa-enrollment:${invitation.userId}` });
    return user;
  });
}
