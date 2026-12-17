import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { randomDigits, sha256 } from "@/lib/security";
import { createOpaqueToken, hashOpaqueToken, normalizeHrEmail } from "@/lib/hr/auth/crypto";
import { evaluateCandidateEmailOtpPolicy } from "@/lib/email-runtime-policy.mjs";
import { sendEmployeePersonalEmailVerification } from "@/lib/email";
import { appendHrAudit } from "@/lib/hr/audit/index";
import { hasEmployeeLifecycleAuthority } from "./employee-lifecycle-authority";
import { requireFinalizedRecruitmentConversionAuthority } from "./final-hiring";

export const EMPLOYEE_EMAIL_OTP_TTL_SECONDS = 600;
export const EMPLOYEE_EMAIL_OTP_ATTEMPTS = 5;

function codeHash(id: string, code: string) {
  const secret = process.env.AUTH_SECRET ?? "";
  if (secret.length < 32) throw new Error("Secure email verification is unavailable because authentication is not configured.");
  return createHmac("sha256", secret).update(`employee-personal-email:${id}:${code}`).digest("hex");
}

export function employeePersonalEmailDigest(email: string) {
  const secret = process.env.AUTH_SECRET ?? "";
  if (secret.length < 32) throw new Error("Secure email verification is unavailable because authentication is not configured.");
  return createHmac("sha256", secret).update(`employee-personal-email-recipient:${normalizeHrEmail(email)}`).digest("hex");
}

function matchesCode(expected: string, id: string, code: string) {
  if (!/^\d{6}$/.test(code) || !/^[a-f0-9]{64}$/i.test(expected)) return false;
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(codeHash(id, code), "hex"));
}

export async function initiateEmployeePersonalEmailVerification(input: {
  organizationId: string; actorUserId: string; applicationId: string; now?: Date;
}) {
  const now = input.now ?? new Date();
  const id = randomBytes(16).toString("hex");
  const token = createOpaqueToken();
  const code = randomDigits();
  const created = await prisma.$transaction(async tx => {
    const app = await tx.jobApplication.findFirstOrThrow({
      where: { id: input.applicationId, organizationId: input.organizationId, deletedAt: null, status: "Hired",
        stages: { some: { stageOrder: 8, status: "Approved" } },
        hrEmployee: { is: { organizationId: input.organizationId } } },
      include: { applicant: true, hrEmployee: true },
    });
    if (!app.hrEmployee) throw new Error("A linked employee record is required before mailbox verification recovery.");
    await requireFinalizedRecruitmentConversionAuthority(tx, { organizationId: input.organizationId, applicationId: app.id, employeeId: app.hrEmployee.id });
    if (!(await hasEmployeeLifecycleAuthority(tx, { organizationId: input.organizationId, actorUserId: input.actorUserId,
      employeeId: app.hrEmployee.id, permission: "user.invite" }))) {
      throw new Error("Only the protected primary administrator or the assigned HR officer with invitation authority may initiate recovery.");
    }
    const email = normalizeHrEmail(app.applicant.email);
    if (!email.includes("@") || email.endsWith(".invalid")) throw new Error("The existing applicant email cannot receive ownership verification. Correct the contact through the governed HR process first.");
    const policy = evaluateCandidateEmailOtpPolicy(process.env, email);
    if (policy.decision !== "ALLOW") throw new Error("The current staging email recipient policy does not allow this address. An authorized owner must update the approved recipient policy before a message can be sent.");
    await tx.hrEmployeePersonalEmailVerification.updateMany({ where: { organizationId: input.organizationId, applicationId: app.id,
      status: "ACTIVE", verifiedAt: null }, data: { status: "REVOKED", revokedAt: now } });
    const record = await tx.hrEmployeePersonalEmailVerification.create({ data: {
      id, organizationId: input.organizationId, applicationId: app.id, recipientEmailDigest: employeePersonalEmailDigest(email),
      tokenHash: hashOpaqueToken(token), codeHash: codeHash(id, code), status: "ACTIVE",
      expiresAt: new Date(now.getTime() + EMPLOYEE_EMAIL_OTP_TTL_SECONDS * 1000), issuedByUserId: input.actorUserId,
    } });
    await appendHrAudit(tx, { organizationId: input.organizationId, actorUserId: input.actorUserId,
      entityType: "JobApplication", entityId: app.id, action: "hr.employee.personal_email_verification_requested",
      newValues: { verificationId: record.id, expiresAt: record.expiresAt },
      reason: "Authorized employee onboarding recovery requested mailbox ownership verification; no candidate identity or document evidence was altered.",
    });
    return { record, email };
  }, { isolationLevel: "Serializable" });

  const base = process.env.APPLICATION_BASE_URL;
  let verificationUrl: URL;
  try { verificationUrl = new URL(`/employee-email-verification/${token}`, base); }
  catch { await failDelivery(created.record.id, "configuration_blocked"); throw new Error("The staging application URL is not configured for secure verification links."); }
  if (verificationUrl.protocol !== "https:") { await failDelivery(created.record.id, "configuration_blocked"); throw new Error("Secure verification requires the configured HTTPS application URL."); }
  const delivery = await sendEmployeePersonalEmailVerification(created.email, code, verificationUrl.toString(), sha256(created.record.id));
  await prisma.hrEmployeePersonalEmailVerification.updateMany({ where: { id: created.record.id, status: "ACTIVE" }, data: { dispatchStatus: delivery.status } });
  if (delivery.status !== "sent") throw new Error("The verification request was recorded, but the email provider did not accept delivery. Review provider and recipient-policy status before retrying.");
  return { verificationId: created.record.id, expiresAt: created.record.expiresAt };
}

async function failDelivery(id: string, status: string) {
  await prisma.hrEmployeePersonalEmailVerification.updateMany({ where: { id, status: "ACTIVE" }, data: { dispatchStatus: status } });
}

export async function verifyEmployeePersonalEmail(token: string, code: string, now = new Date()) {
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) throw new Error("This verification link is invalid or expired. Ask authorized HR to issue a new one.");
  const tokenHash = hashOpaqueToken(token);
  const result = await prisma.$transaction(async tx => {
    const located = await tx.hrEmployeePersonalEmailVerification.findUnique({ where: { tokenHash }, select: { id: true } });
    if (!located) throw new Error("This verification link is invalid or expired. Ask authorized HR to issue a new one.");
    await tx.$queryRaw`SELECT id FROM "HrEmployeePersonalEmailVerification" WHERE id = ${located.id} AND "tokenHash" = ${tokenHash} FOR UPDATE`;
    const challenge = await tx.hrEmployeePersonalEmailVerification.findUnique({ where: { tokenHash }, include: {
      application: { include: { applicant: true, hrEmployee: true, stages: { where: { stageOrder: 8 }, select: { status: true } } } },
    } });
    if (!challenge || challenge.status !== "ACTIVE" || challenge.revokedAt || challenge.verifiedAt || challenge.expiresAt <= now ||
      challenge.attemptCount >= EMPLOYEE_EMAIL_OTP_ATTEMPTS) throw new Error("This verification link is invalid, expired or already used. Ask authorized HR to issue a new one.");
    if (!challenge.application.hrEmployee || challenge.application.status !== "Hired" || !challenge.application.stages.some(stage => stage.status === "Approved") ||
      employeePersonalEmailDigest(challenge.application.applicant.email) !== challenge.recipientEmailDigest) {
      await tx.hrEmployeePersonalEmailVerification.update({ where: { id: challenge.id }, data: { status: "REVOKED", revokedAt: now } });
      return { error: "The employee contact or hiring status changed. Ask authorized HR to review the record and issue a new verification if appropriate." } as const;
    }
    if (!matchesCode(challenge.codeHash, challenge.id, code)) {
      const next = challenge.attemptCount + 1;
      await tx.hrEmployeePersonalEmailVerification.update({ where: { id: challenge.id }, data: {
        attemptCount: next, ...(next >= EMPLOYEE_EMAIL_OTP_ATTEMPTS ? { status: "REVOKED", revokedAt: now } : {}),
      } });
      return { error: next >= EMPLOYEE_EMAIL_OTP_ATTEMPTS ? "Too many incorrect codes. Ask authorized HR to issue a new verification." : "That code is not correct. Check the latest email and try again." } as const;
    }
    if (evaluateCandidateEmailOtpPolicy(process.env, challenge.application.applicant.email).decision !== "ALLOW") {
      throw new Error("The current staging recipient policy no longer permits this address. Contact the staging administrator.");
    }
    const changed = await tx.hrEmployeePersonalEmailVerification.updateMany({ where: { id: challenge.id, status: "ACTIVE", verifiedAt: null,
      attemptCount: challenge.attemptCount, expiresAt: { gt: now } }, data: { status: "VERIFIED", verifiedAt: now } });
    if (changed.count !== 1) throw new Error("Verification changed while being submitted. Ask authorized HR to issue a new link.");
    await appendHrAudit(tx, { organizationId: challenge.organizationId,
      entityType: "JobApplication", entityId: challenge.applicationId, action: "hr.employee.personal_email_verified",
      newValues: { verificationId: challenge.id, method: "EMAIL_OTP", verifiedAt: now },
      reason: "The applicant demonstrated control of the existing personal email mailbox through a single-use code.",
    });
    return { applicationId: challenge.applicationId, verifiedAt: now } as const;
  }, { isolationLevel: "Serializable" });
  if ("error" in result) throw new Error(result.error);
  return result;
}

export function isExistingPersonalEmailProof(identity: {
  organizationId: string; policyId: string; proofReference: string; proofedByUserId: string; provedAt: Date; revokedAt: Date | null;
  policy: { id: string; identityMode: string; approvedAt: Date; effectiveFrom: Date };
} | null, applicant: { organizationId: string | null; email: string }, organizationId: string) {
  if (!identity || identity.organizationId !== organizationId || identity.revokedAt || applicant.organizationId !== organizationId ||
    applicant.email.trim().toLowerCase().endsWith(".invalid") || identity.proofedByUserId !== "SYSTEM_EMAIL_OTP" ||
    identity.policyId !== identity.policy.id || identity.policy.identityMode !== "STAGING_EMAIL_OTP" ||
    identity.provedAt < identity.policy.approvedAt || identity.provedAt < identity.policy.effectiveFrom) return false;
  const expected = `STAGING_EMAIL_OTP:${sha256(JSON.stringify([organizationId, applicant.email.trim().toLowerCase()]))}`;
  return identity.proofReference === expected && identity.provedAt.getTime() <= Date.now();
}
