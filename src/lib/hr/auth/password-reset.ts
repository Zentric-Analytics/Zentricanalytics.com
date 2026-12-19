import { prisma } from "@/lib/prisma";
import { appendHrAudit } from "@/lib/hr/audit";
import { createOpaqueToken, hashHrPassword, hashOpaqueToken, normalizeHrEmail, passwordMeetsPolicy, sealHrCredential } from "./crypto";
import { enqueueHrEmail } from "@/lib/hr/notifications/outbox";
import { tokenCanBeConsumed } from "./tokens";

export const RESET_LINK_TTL_SECONDS = 30 * 60;
export const RESET_RESEND_COOLDOWN_SECONDS = 60;

export class PasswordResetError extends Error {
  constructor(public code: "cooldown" | "session" | "policy") { super(code); }
}

export async function requestPasswordReset(organizationId: string, emailInput: string, now = new Date()) {
  const email = normalizeHrEmail(emailInput);
  const user = await prisma.hrUser.findUnique({ where: { organizationId_email: { organizationId, email } }, include: { employee: true } });
  if (!user || user.status !== "ACTIVE") return { challengeId: createOpaqueToken(), issued: false };
  const rawToken = createOpaqueToken(32);
  const challenge = await prisma.$transaction(async (tx) => {
    await tx.hrPasswordResetChallenge.updateMany({ where: { userId: user.id, status: "ACTIVE" }, data: { status: "REVOKED" } });
    await tx.hrPasswordResetToken.updateMany({ where: { userId: user.id, status: "ACTIVE" }, data: { status: "REVOKED" } });
    const expiresAt = new Date(now.getTime() + RESET_LINK_TTL_SECONDS * 1000);
    // The challenge is the existing durable outbox reference. The high-entropy
    // token is the sole recovery authority; no code is sent or required.
    const created = await tx.hrPasswordResetChallenge.create({ data: { userId: user.id, codeHash: hashOpaqueToken(createOpaqueToken()), expiresAt, createdAt: now } });
    await tx.hrPasswordResetToken.create({ data: { userId: user.id, tokenHash: hashOpaqueToken(rawToken), expiresAt } });
    const recipientName = user.employee ? `${user.employee.preferredName ?? user.employee.legalFirstName} ${user.employee.lastName}` : undefined;
    await enqueueHrEmail(tx, { organizationId, recipient: user.email, template: "hr-password-reset", recruitmentContext: Boolean(user.employee?.recruitmentApplicationId), subject: "Reset your Zentric HRMS password", payload: { credentialEnvelope: sealHrCredential(rawToken), recipientName }, resetChallengeId: created.id, messageExpiresAt: created.expiresAt, idempotencyKey: `hr-password-reset:${created.id}` });
    await appendHrAudit(tx, { organizationId, actorUserId: user.id, entityType: "HrUser", entityId: user.id, action: "hr.password.reset_requested" });
    return created;
  });
  return { challengeId: challenge.id, issued: true };
}

export async function resendPasswordReset(challengeId: string, now = new Date()) {
  const challenge = await prisma.hrPasswordResetChallenge.findUnique({ where: { id: challengeId }, include: { user: true } });
  if (!challenge || challenge.user.status !== "ACTIVE") return { challengeId: createOpaqueToken(), issued: false };
  if (now.getTime() - challenge.createdAt.getTime() < RESET_RESEND_COOLDOWN_SECONDS * 1000) throw new PasswordResetError("cooldown");
  return requestPasswordReset(challenge.user.organizationId, challenge.user.email, now);
}

export async function consumePasswordReset(rawToken: string, password: string, confirmation: string, now = new Date()) {
  if (password !== confirmation) throw new PasswordResetError("policy");
  if (!passwordMeetsPolicy(password)) throw new PasswordResetError("policy");
  const reset = await prisma.hrPasswordResetToken.findUnique({ where: { tokenHash: hashOpaqueToken(rawToken) }, include: { user: { include: { employee: true } } } });
  if (!tokenCanBeConsumed(reset, now) || reset!.user.status !== "ACTIVE" || reset!.user.deletedAt) throw new PasswordResetError("session");
  const passwordHash = await hashHrPassword(password);
  await prisma.$transaction(async (tx) => {
    const consumed = await tx.hrPasswordResetToken.updateMany({ where: { id: reset!.id, status: "ACTIVE", usedAt: null, expiresAt: { gt: now } }, data: { status: "USED", usedAt: now } });
    if (!consumed.count) throw new PasswordResetError("session");
    const updated = await tx.hrUser.updateMany({ where: { id: reset!.userId, organizationId: reset!.user.organizationId, status: "ACTIVE", deletedAt: null }, data: { passwordHash } });
    if (updated.count !== 1) throw new PasswordResetError("session");
    await tx.hrSession.updateMany({ where: { userId: reset!.userId, revokedAt: null }, data: { revokedAt: now } });
    await tx.hrPasswordResetChallenge.updateMany({ where: { userId: reset!.userId, status: "ACTIVE" }, data: { status: "REVOKED" } });
    await tx.hrPasswordResetToken.updateMany({ where: { userId: reset!.userId, status: "ACTIVE" }, data: { status: "REVOKED" } });
    await appendHrAudit(tx, { organizationId: reset!.user.organizationId, actorUserId: reset!.userId, entityType: "HrUser", entityId: reset!.userId, action: "hr.password.reset" });
    await enqueueHrEmail(tx, { organizationId: reset!.user.organizationId, recipient: reset!.user.email, template: "hr-password-reset-complete", recruitmentContext: Boolean(reset!.user.employee?.recruitmentApplicationId), subject: "Your Zentric HR password was changed", payload: { href: "/hr/login" }, idempotencyKey: `hr-password-reset-complete:${reset!.id}` });
  });
}
