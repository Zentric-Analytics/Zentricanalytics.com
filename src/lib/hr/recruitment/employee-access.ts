import { z } from "zod";
import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { appendHrAudit } from "@/lib/hr/audit";
import { createHrInvitation } from "@/lib/hr/auth/invitations";
import { requireFinalizedRecruitmentConversionAuthority } from "./final-hiring";
import { hasEmployeeLifecycleAuthority } from "./employee-lifecycle-authority";
import { createOpaqueToken, hashOpaqueToken, normalizeHrEmail, sealHrCredential } from "../auth/crypto";
import { processHrOutboxItem } from "../notifications/worker";
import { enqueueHrEmail } from "../notifications/outbox";
import { STAGING_EMAIL_OTP } from "./candidate-intake-policy";
import { EMAIL_OTP_PROOF_ACTOR, stagingEmailProofReference } from "./candidate-intake-identity";
import { employeePersonalEmailDigest } from "./employee-personal-email-verification";

type LinkedInvitationInput = {
  organizationId: string; actorUserId: string; employeeId: string; replaceInvitationId?: string;
};
async function authorizeLinkedSetup(tx: Prisma.TransactionClient, input: LinkedInvitationInput) {
    const employee = await tx.hrEmployee.findFirstOrThrow({ where: { id: input.employeeId, organizationId: input.organizationId }, include: { recruitmentApplication: { include: { stages: true, candidateIdentity: { include: { applicant: true } } } } } });
    const application = employee.recruitmentApplication;
    if (!(await hasEmployeeLifecycleAuthority(tx, { ...input, permission: "user.invite" }))) {
      throw new Error("The current primary administrator or assigned HR officer with invitation authority is required.");
    }
    if (!["DRAFT", "PRE_HIRE", "ONBOARDING", "ACTIVE"].includes(employee.employmentStatus)) {
      throw new Error("This employee's employment status does not permit new account setup.");
    }
    if (!application || application.organizationId !== input.organizationId || application.deletedAt || application.status !== "Hired" || !application.stages.some((stage) => stage.stageOrder === 8 && stage.status === "Approved")) {
      throw new Error("Completed final HR approval and a linked hired application are required.");
    }
    await requireFinalizedRecruitmentConversionAuthority(tx, { ...input, applicationId: application.id });
    const parsed = z.string().email().max(180).safeParse(employee.companyEmail?.trim().toLowerCase());
    if (!parsed.success) throw new Error("Assign a valid company email before issuing the invitation.");
    if (!parsed.data.endsWith("@zentricanalytics.com")) throw new Error("Employee mailbox must use the authorized zentricanalytics.com domain.");
    if (!employee.mailboxVerifiedAt || employee.mailboxVerifiedEmail !== parsed.data || employee.mailboxVerifiedEmail !== normalizeHrEmail(employee.companyEmail ?? "")) {
      throw new Error("Confirm access to the current company mailbox before issuing the HRMS invitation.");
    }
    return { employee, application, email: parsed.data };
}

function validatedMailboxLoginUrl(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("Enter the company-provided HTTPS mailbox login URL."); }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.search || url.hash ||
      /^(localhost|.*\.local)$/i.test(url.hostname)) throw new Error("Mailbox login URL must be a public HTTPS login page without embedded credentials or tokens.");
  return url.toString();
}

function validatedProviderSetupLink(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("Enter the provider-issued HTTPS mailbox setup link."); }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password || /^(localhost|.*\.local)$/i.test(url.hostname)) {
    throw new Error("The provider-issued setup link must be HTTPS and must not embed credentials.");
  }
  return url.toString();
}

export async function createCompanyMailboxSetup(input: { organizationId: string; actorUserId: string; employeeId: string; companyEmail: string; loginUrl: string; setupMode: "provider" | "temporary"; secureSetupLink?: string; temporaryCredential?: string; providerRequiresChange?: boolean; instructions: string }) {
  const companyEmail = normalizeHrEmail(z.string().email().max(180).parse(input.companyEmail));
  if (!companyEmail.endsWith("@zentricanalytics.com")) throw new Error("Employee mailbox must use the authorized zentricanalytics.com domain.");
  const loginUrl = validatedMailboxLoginUrl(input.loginUrl);
  const secureSetupLink = input.setupMode === "provider" ? validatedProviderSetupLink(input.secureSetupLink ?? "") : null;
  if (secureSetupLink && new URL(secureSetupLink).hostname !== new URL(loginUrl).hostname) throw new Error("Use the company provider's secure setup link on the assigned mailbox login host.");
  const temporaryCredential = input.setupMode === "temporary" ? z.string().min(12).max(256).parse(input.temporaryCredential) : null;
  if (input.setupMode === "temporary" && input.providerRequiresChange !== true) throw new Error("Confirm that the provider forces a change of this temporary credential at first sign-in.");
  if (!["provider", "temporary"].includes(input.setupMode)) throw new Error("Choose a supported mailbox setup method.");
  const instructions = z.string().trim().min(5).max(1000).parse(input.instructions);
  if (/(?:password|passcode|secret|token|verification\s+code)\s*[:=]/i.test(instructions)) {
    throw new Error("Do not enter passwords, setup codes or bearer tokens. Use the company provider's secure setup link.");
  }
  const requestFingerprint = crypto.createHmac("sha256", process.env.AUTH_SECRET ?? "").update(JSON.stringify([companyEmail, loginUrl, input.setupMode, secureSetupLink, temporaryCredential, instructions])).digest("hex");
  const result = await prisma.$transaction(async tx => {
    const employee = await tx.hrEmployee.findFirstOrThrow({ where: { id: input.employeeId, organizationId: input.organizationId }, include: {
      user: true, recruitmentApplication: { include: { stages: true, applicant: { include: { candidateIdentity: { include: { policy: true } } } } } },
    } });
    const application = employee.recruitmentApplication;
    if (!application || application.status !== "Hired" || !application.stages.some(stage => stage.stageOrder === 8 && stage.status === "Approved")) throw new Error("Final Stage 8 approval and the linked hired application are required.");
    await requireFinalizedRecruitmentConversionAuthority(tx, { organizationId: input.organizationId, applicationId: application.id, employeeId: employee.id });
    if (!(await hasEmployeeLifecycleAuthority(tx, { organizationId: input.organizationId, actorUserId: input.actorUserId, employeeId: employee.id, permission: "user.invite" }))) throw new Error("The current primary administrator or assigned HR officer with invitation authority is required.");
    const identity = application.applicant.candidateIdentity;
    const currentEmail = normalizeHrEmail(application.applicant.email);
    const priorOtpProof = Boolean(identity && identity.organizationId === input.organizationId && !identity.revokedAt && identity.applicantId === application.applicantId &&
      identity.policy.identityMode === STAGING_EMAIL_OTP && identity.proofedByUserId === EMAIL_OTP_PROOF_ACTOR &&
      identity.proofReference === stagingEmailProofReference(input.organizationId, currentEmail) &&
      identity.provedAt >= identity.policy.approvedAt && identity.provedAt >= identity.policy.effectiveFrom && identity.provedAt <= new Date() &&
      !currentEmail.endsWith(".invalid"));
    const recoveryOtpProof = !priorOtpProof && await tx.hrEmployeePersonalEmailVerification.findFirst({ where: {
      organizationId: input.organizationId, applicationId: application.id, recipientEmailDigest: employeePersonalEmailDigest(currentEmail),
      status: "VERIFIED", verifiedAt: { not: null }, revokedAt: null,
    }, select: { id: true } });
    if (!priorOtpProof && !recoveryOtpProof) throw new Error("A current verified candidate personal email is required for mailbox setup instructions. Use Employee Account Setup to send a new one-time verification code.");
    const previousRevision = employee.mailboxSetupRevision;
    const previousKey = `hr-mailbox-welcome:${employee.id}:${previousRevision}:${requestFingerprint}`;
    const existingRequest = previousRevision ? await tx.hrEmailOutbox.findUnique({ where: { idempotencyKey: previousKey }, select: { id: true, status: true } }) : null;
    const terminalDeliveryFailure = existingRequest && (existingRequest.status === "BOUNCED" || existingRequest.status === "ABANDONED");
    if (existingRequest && !terminalDeliveryFailure && input.setupMode === "provider") return { employee, outboxId: existingRequest.id, organizationId: input.organizationId };
    if (existingRequest && !terminalDeliveryFailure && input.setupMode === "temporary") {
      const activeHandoff = await tx.hrMailboxCredentialHandoff.findFirst({ where: { organizationId: input.organizationId, employeeId: employee.id,
        mailboxSetupRevision: previousRevision, consumedAt: null, revokedAt: null, expiresAt: { gt: new Date() }, credentialEnvelope: { not: null } }, select: { id: true } });
      if (activeHandoff) return { employee, outboxId: existingRequest.id, organizationId: input.organizationId };
    }
    if (employee.userId && normalizeHrEmail(employee.companyEmail ?? "") !== companyEmail) throw new Error("The linked HRMS account email cannot be changed through mailbox setup.");
    const owner = await tx.hrEmployee.findFirst({ where: { organizationId: input.organizationId, companyEmail, id: { not: employee.id } }, select: { id: true } });
    if (owner) throw new Error("This company email is already assigned to another employee.");
    const changed = normalizeHrEmail(employee.companyEmail ?? "") !== companyEmail;
    const revision = employee.mailboxSetupRevision + 1;
    const revoked = await tx.hrMailboxCredentialHandoff.updateMany({ where: { organizationId: input.organizationId, employeeId: employee.id,
      consumedAt: null, revokedAt: null, mailboxSetupRevision: { lt: revision } }, data: { credentialEnvelope: null, revokedAt: new Date() } });
    if (revoked.count) await appendHrAudit(tx, { organizationId: input.organizationId, actorUserId: input.actorUserId, entityType: "HrEmployee", entityId: employee.id,
      action: "hr.employee.mailbox_temporary_credential_revoked", newValues: { count: revoked.count, setupRevision: revision },
      reason: "A newer mailbox setup revision invalidated unused temporary credential handoffs" });
    const updated = await tx.hrEmployee.update({ where: { id: employee.id }, data: {
      companyEmail, companyEmailStatus: "PENDING", mailboxLoginUrl: loginUrl, mailboxInstructions: instructions,
      mailboxSetupRevision: revision,
      ...(changed ? { mailboxVerifiedAt: null, mailboxVerifiedById: null, mailboxVerifiedEmail: null } : {}),
    } });
    const handoffToken = input.setupMode === "temporary" ? createOpaqueToken(32) : null;
    const handoffExpiresAt = handoffToken ? new Date(Date.now() + 30 * 60 * 1000) : null;
    if (handoffToken && handoffExpiresAt && temporaryCredential) await tx.hrMailboxCredentialHandoff.create({ data: {
      organizationId: input.organizationId, employeeId: employee.id, applicationId: application.id, mailboxSetupRevision: revision,
      recipientEmailDigest: employeePersonalEmailDigest(currentEmail), tokenHash: hashOpaqueToken(handoffToken),
      credentialEnvelope: sealHrCredential(temporaryCredential), expiresAt: handoffExpiresAt,
    } });
    const mailboxNotice = await enqueueHrEmail(tx, {
      organizationId: input.organizationId, recipient: application.applicant.email, template: "hr-mailbox-welcome", recruitmentContext: true,
      subject: "Welcome to Zentric Analytics — Set Up Your Company Email",
      payload: { employeeId: employee.id, setupRevision: revision, recipientName: `${employee.preferredName ?? employee.legalFirstName} ${employee.lastName}`,
        companyEmail, loginUrl, instructions, deliveryMode: input.setupMode, ...(secureSetupLink ? { secureSetupEnvelope: sealHrCredential(secureSetupLink) } : {}),
        ...(handoffToken && handoffExpiresAt ? { handoffEnvelope: sealHrCredential(handoffToken), handoffExpiresAt: handoffExpiresAt.toISOString(),
          recipientEmailDigest: employeePersonalEmailDigest(currentEmail), applicationId: application.id, setupRevision: revision } : {}),
        href: "/hr/login" },
      idempotencyKey: `hr-mailbox-welcome:${employee.id}:${revision}:${requestFingerprint}`,
      ...(handoffExpiresAt ? { messageExpiresAt: handoffExpiresAt } : {}),
    });
    if (!mailboxNotice) throw new Error("Mailbox setup email could not be queued.");
    await appendHrAudit(tx, { organizationId: input.organizationId, actorUserId: input.actorUserId, entityType: "HrEmployee", entityId: employee.id,
      action: "hr.employee.mailbox_setup_instructions_queued", newValues: { companyEmail, revision, outboxId: mailboxNotice.id },
      reason: "Company-provided secure mailbox setup instructions sent to the Stage 2 verified personal email" });
    return { employee: updated, outboxId: mailboxNotice.id, organizationId: input.organizationId };
  }, { isolationLevel: "Serializable" });
  try { await processHrOutboxItem(result.outboxId, new Date(), result.organizationId); } catch { /* scheduled outbox worker retries safely */ }
  return result.employee;
}

export async function confirmCompanyMailboxAccess(input: { organizationId: string; actorUserId: string; employeeId: string; confirmed: boolean }) {
  if (!input.confirmed) throw new Error("Confirm that the employee has accessed the assigned mailbox before saving verification.");
  return prisma.$transaction(async tx => {
    const employee = await tx.hrEmployee.findFirstOrThrow({ where: { id: input.employeeId, organizationId: input.organizationId }, include: { recruitmentApplication: { include: { stages: true } } } });
    const application = employee.recruitmentApplication;
    if (!application || application.status !== "Hired" || !application.stages.some(stage => stage.stageOrder === 8 && stage.status === "Approved")) throw new Error("Final Stage 8 approval and the linked hired application are required.");
    await requireFinalizedRecruitmentConversionAuthority(tx, { organizationId: input.organizationId, applicationId: application.id, employeeId: employee.id });
    if (!(await hasEmployeeLifecycleAuthority(tx, { organizationId: input.organizationId, actorUserId: input.actorUserId, employeeId: employee.id, permission: "employee.update" }))) throw new Error("The current primary administrator or assigned HR officer for this employee may record mailbox verification.");
    const companyEmail = normalizeHrEmail(employee.companyEmail ?? "");
    if (!companyEmail || !companyEmail.endsWith("@zentricanalytics.com") || !employee.mailboxLoginUrl) throw new Error("Complete the company mailbox assignment and setup instructions first.");
    const setup = await tx.hrEmailOutbox.findFirst({ where: { organizationId: input.organizationId, template: "hr-mailbox-welcome",
      AND: [{ payload: { path: ["employeeId"], equals: employee.id } },
        { OR: [
          { payload: { path: ["setupRevision"], equals: employee.mailboxSetupRevision } },
          { idempotencyKey: `hr-mailbox-welcome:${employee.id}:${employee.mailboxSetupRevision}` },
        ] }],
      status: { in: ["PROVIDER_ACCEPTED", "DELIVERY_UNCONFIRMED", "DELAYED", "DELIVERED"] },
    }, select: { id: true } });
    if (!setup) throw new Error("Mailbox setup email has not yet been accepted by the email provider. Resolve its delivery status first.");
    const verifiedAt = new Date();
    const updated = await tx.hrEmployee.update({ where: { id: employee.id }, data: {
      companyEmailStatus: "ACTIVE", mailboxVerifiedAt: verifiedAt, mailboxVerifiedById: input.actorUserId, mailboxVerifiedEmail: companyEmail,
    } });
    await appendHrAudit(tx, { organizationId: input.organizationId, actorUserId: input.actorUserId, entityType: "HrEmployee", entityId: employee.id,
      action: "hr.employee.mailbox_access_confirmed", newValues: { companyEmail, verifiedAt, setupOutboxId: setup.id },
      reason: "Assigned HR confirmed employee access to the existing company mailbox" });
    return updated;
  }, { isolationLevel: "Serializable" });
}

async function provisionLinkedAccount(input: LinkedInvitationInput) {
  // Only retry a transaction PostgreSQL has aborted. Re-read all eligibility and
  // linkage on each attempt; never include external invitation delivery here.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
    const { employee, application, email } = await authorizeLinkedSetup(tx, input);
    const existing = await tx.hrUser.findUnique({ where: { organizationId_email: { organizationId: input.organizationId, email } }, include: { employee: true } });
    if (existing && (existing.employee?.id !== employee.id || (employee.userId && employee.userId !== existing.id))) {
      throw new Error("Company email belongs to another account; resolve the identity link first.");
    }
    if (employee.userId && (!existing || existing.id !== employee.userId)) {
      throw new Error("The linked account does not match the assigned company email.");
    }
    if (existing && (existing.status !== "INVITED" || existing.passwordHash)) {
      throw new Error("This account is already set up or is not eligible for an invitation.");
    }
    const user = existing ?? await tx.hrUser.create({ data: { organizationId: input.organizationId, email, status: "INVITED" } });
    const role = await tx.hrRole.findUniqueOrThrow({ where: { organizationId_key: { organizationId: input.organizationId, key: "EMPLOYEE" } } });
    await tx.hrUserRole.upsert({ where: { userId_roleId: { userId: user.id, roleId: role.id } }, update: { revokedAt: null, assignedById: input.actorUserId }, create: { userId: user.id, roleId: role.id, assignedById: input.actorUserId } });
    if (employee.userId !== user.id) {
      await tx.hrEmployee.update({ where: { id: employee.id }, data: { userId: user.id } });
      await appendHrAudit(tx, { organizationId: input.organizationId, actorUserId: input.actorUserId, entityType: "HrEmployee", entityId: employee.id, action: "hr.employee.account_linked", newValues: { applicationId: application.id, userId: user.id } });
    }
    return { userId: user.id, email };
  }, { isolationLevel: "Serializable" });
    } catch (error) {
      if ((error as { code?: string } | null)?.code !== "P2034") throw error;
      if (attempt === 2) throw new Error("Account setup changed while saving. Reload and try again.");
    }
  }
  throw new Error("Account setup could not complete. Reload and try again.");
}

export async function createLinkedEmployeeInvitation(input: LinkedInvitationInput) {
  const provisioned = await provisionLinkedAccount(input);
  // Retry after a delivery failure reuses the same stable employee/account link.
  const result = await createHrInvitation({ organizationId: input.organizationId, userId: provisioned.userId, createdById: input.actorUserId, recipient: provisioned.email,
    ...(input.replaceInvitationId ? { replaceInvitationId: input.replaceInvitationId } : {}) }, async tx => {
    const current = await authorizeLinkedSetup(tx, input);
    if (current.employee.userId !== provisioned.userId || current.email !== provisioned.email) {
      throw new Error("Employee account linkage changed. Reload before sending the invitation.");
    }
  });
  return { userId: provisioned.userId, invitationId: result.invitation.id };
}
