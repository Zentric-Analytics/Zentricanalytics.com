import crypto from "node:crypto";
import { requireCurrentDocumentInspection } from "./document-inspection";
import { eligibilityRequirementKeys, invalidateDocumentVerification, prepareRequirementVerification, requireCurrentHandoverVerification } from "./verification-evidence";
import { isContractualOffer } from "./employment-start";
import type { Prisma } from "@prisma/client";
import { appendHrAudit } from "../audit";
import { enqueueHrEmail } from "../notifications/outbox";
import { assertHandoverTransition, evaluatePreHireEligibility, type HandoverStatus } from "./states";
import { assertRecruitmentStageAccess } from "./stage-access";
import { lockHrAuthority } from "./hr-authority-lock";
import { carryForwardStage2Identity } from "./stage2-identity";
import { hasCurrentPrimaryAdminAuthority } from "../permissions/primary-admin";

type Client = Prisma.TransactionClient;

export async function assertNamedHrHandoverAccess(tx: Client, input: { organizationId: string; handoverId: string; actorUserId: string }) {
  const handover = await tx.hrRecruitmentHandover.findFirstOrThrow({ where: { id: input.handoverId, organizationId: input.organizationId } });
  await assertRecruitmentStageAccess(tx, { organizationId: input.organizationId, applicationId: handover.applicationId, actorUserId: input.actorUserId, stage: 6 });
  return handover;
}

export async function initializeHandoverRequirements(tx: Client, organizationId: string, handoverId: string) {
  await tx.hrRecruitmentRequirementDefinition.createMany({
    data: [
      { organizationId, key: "IDENTITY", name: "Identity verification", blocking: true, evidenceType: "DOCUMENT" },
      { organizationId, key: "RIGHT_TO_WORK", name: "Employment eligibility verification", blocking: true, evidenceType: "DOCUMENT" },
    ],
    skipDuplicates: true,
  });
  const definitions = await tx.hrRecruitmentRequirementDefinition.findMany({
    where: { organizationId, key: { in: [...eligibilityRequirementKeys] } },
    orderBy: { key: "asc" },
  });
  await tx.hrRecruitmentRequirement.createMany({
    data: definitions.map((definition) => ({
      handoverId,
      definitionId: definition.id,
      blocking: definition.blocking,
    })),
    skipDuplicates: true,
  });
  await carryForwardStage2Identity(tx, { organizationId, applicationId: (await tx.hrRecruitmentHandover.findFirstOrThrow({
    where: { id: handoverId, organizationId }, select: { applicationId: true },
  })).applicationId, handoverId });
  return tx.hrRecruitmentRequirement.findMany({ where: { handoverId } });
}

export async function reviewRecruitmentDocument(
  tx: Client,
  input: {
    organizationId: string;
    handoverId: string;
    uploadedDocumentId: string;
    documentVersion: number;
    reviewScope: "HIRING_TEAM" | "HR";
    decision: "VERIFIED" | "REJECTED" | "REPLACEMENT_REQUESTED";
    actorUserId: string;
    reason?: string;
  },
) {
  const handover = await tx.hrRecruitmentHandover.findFirstOrThrow({
    where: { id: input.handoverId, organizationId: input.organizationId },
  });
  await assertRecruitmentStageAccess(tx, { organizationId: input.organizationId, applicationId: handover.applicationId, actorUserId: input.actorUserId, stage: input.reviewScope === "HR" ? 6 : 3 });
  await tx.uploadedDocument.findFirstOrThrow({
    where: { id: input.uploadedDocumentId, applicationId: handover.applicationId },
  });
  if (input.decision !== "VERIFIED" && !input.reason?.trim()) throw new Error("A reason is required when a document is not verified.");
  const { inspection } = input.decision === "VERIFIED"
    ? await requireCurrentDocumentInspection(tx, {
      organizationId: input.organizationId, handoverId: handover.id,
      uploadedDocumentId: input.uploadedDocumentId, documentVersion: input.documentVersion, actorUserId: input.actorUserId,
    })
    : { inspection: null };
  const existingReview = await tx.hrRecruitmentDocumentReview.findUnique({
    where: {
      handoverId_uploadedDocumentId_documentVersion_reviewScope: {
        handoverId: handover.id,
        uploadedDocumentId: input.uploadedDocumentId,
        documentVersion: input.documentVersion,
        reviewScope: input.reviewScope,
      },
    },
  });
  if (existingReview?.replacedById) throw new Error("A newer document version was submitted. Review the latest version.");
  if (existingReview?.inspectionId && input.decision !== "VERIFIED") {
    await invalidateDocumentVerification(tx, input);
  }
  let review;
  if (existingReview) {
    const claimed = await tx.hrRecruitmentDocumentReview.updateMany({
      where: { id: existingReview.id, replacedById: null },
      data: {
        status: input.decision,
          inspectionId: inspection?.id ?? null,
        reviewedById: input.actorUserId,
        reason: input.reason,
        reviewedAt: new Date(),
      },
    });
    if (claimed.count !== 1) throw new Error("A newer document version was submitted. Review the latest version.");
    review = await tx.hrRecruitmentDocumentReview.findUniqueOrThrow({ where: { id: existingReview.id } });
  } else {
    review = await tx.hrRecruitmentDocumentReview.create({
      data: {
      handoverId: handover.id,
      uploadedDocumentId: input.uploadedDocumentId,
      documentVersion: input.documentVersion,
      reviewScope: input.reviewScope,
      status: input.decision,
      inspectionId: inspection?.id ?? null,
      reviewedById: input.actorUserId,
      reason: input.reason,
      reviewedAt: new Date(),
      },
    });
  }
  await appendHrAudit(tx, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    entityType: "HrRecruitmentDocumentReview",
    entityId: review.id,
    action: `hr.recruitment.document.${input.decision.toLowerCase()}`,
    newValues: { reviewScope: input.reviewScope, status: input.decision, documentVersion: input.documentVersion },
    reason: input.reason ?? "Document verified",
    correlationId: crypto.randomUUID(),
  });
  const application = await tx.jobApplication.findFirstOrThrow({ where: { id: handover.applicationId, organizationId: input.organizationId }, include: { applicant: true } });
  const template = input.decision === "VERIFIED" ? "hr-document-available" : input.decision === "REJECTED" ? "hr-document-rejected" : "hr-document-requested";
  await enqueueHrEmail(tx, {
    organizationId: input.organizationId,
    recipient: application.applicant.email,
    template,
    recruitmentContext: true,
    subject: input.decision === "VERIFIED" ? "Your document was approved" : input.decision === "REJECTED" ? "Your document was rejected" : "A replacement document is requested",
    payload: { uploadedDocumentId: input.uploadedDocumentId, documentVersion: input.documentVersion, recipientName: application.applicant.fullName, href: `/track?applicationId=${encodeURIComponent(application.applicationId)}&email=${encodeURIComponent(application.applicant.email)}` },
    idempotencyKey: `recruitment-document-${input.decision.toLowerCase()}:${review.id}:${input.documentVersion}`,
  });
  return review;
}

export async function evaluateHandoverEligibility(tx: Client, organizationId: string, handoverId: string) {
  const handover = await tx.hrRecruitmentHandover.findFirstOrThrow({
    where: { id: handoverId, organizationId },
    include: {
      offerAcceptance: { include: { offer: { include: { acceptedVersion: true } } } },
      requirements: true,
      documentReviews: true,
      conversion: true,
    },
  });
  const acceptedVersion = handover.offerAcceptance.offer.acceptedVersion;
  const documentBlockers = handover.documentReviews.filter((review) =>
    review.reviewScope === "HR" && (review.status !== "VERIFIED" || !review.inspectionId) && !review.replacedById,
  );
  const base = evaluatePreHireEligibility({
    handoverStatus: handover.status as HandoverStatus,
    acceptedOfferValid: Boolean(acceptedVersion),
    employmentDetailsComplete: Boolean(
      acceptedVersion && isContractualOffer(acceptedVersion),
    ),
    employeeAlreadyLinked: Boolean(handover.conversion),
    requiredApprovalsComplete: handover.status === "APPROVED",
    requirements: [],
  });
  const blockers = [...base.blockers, ...documentBlockers.map((review) => `document:${review.uploadedDocumentId}:${review.status.toLowerCase()}`)];
  if (!handover.conversion) {
    try {
      await requireCurrentHandoverVerification(tx, { organizationId, handoverId });
    } catch {
      blockers.push("Current case-specific identity and employment eligibility evidence is unresolved.");
    }
  }
  return { eligible: base.eligible && blockers.length === 0, blockers };
}

export async function transitionHandover(
  tx: Client,
  input: {
    organizationId: string;
    handoverId: string;
    actorUserId: string;
    expectedVersion: number;
    to: HandoverStatus;
    reason: string;
  },
) {
  const handover = await assertNamedHrHandoverAccess(tx, input);
  assertHandoverTransition(handover.status as HandoverStatus, input.to);
  if (input.to === "APPROVED") {
    await requireCurrentHandoverVerification(tx, { organizationId: input.organizationId, handoverId: handover.id });
  }
  const result = await tx.hrRecruitmentHandover.updateMany({
    where: { id: handover.id, organizationId: input.organizationId, version: input.expectedVersion },
    data: {
      status: input.to,
      version: { increment: 1 },
      approvedAt: input.to === "APPROVED" ? new Date() : handover.approvedAt,
      approvedById: input.to === "APPROVED" ? input.actorUserId : handover.approvedById,
      cancellationReason: input.to === "CANCELLED" ? input.reason : handover.cancellationReason,
    },
  });
  if (result.count !== 1) throw new Error("Handover changed concurrently. Reload and try again.");
  await appendHrAudit(tx, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    entityType: "HrRecruitmentHandover",
    entityId: handover.id,
    action: `hr.recruitment.handover.${input.to.toLowerCase()}`,
    previousValues: { status: handover.status, version: handover.version },
    newValues: { status: input.to, version: handover.version + 1 },
    reason: input.reason,
  });
  return { ...handover, status: input.to, version: handover.version + 1 };
}

export async function updateRecruitmentRequirement(
  tx: Client,
  input: {
    organizationId: string;
    requirementId: string;
    actorUserId: string;
    expectedVersion: number;
    to: "PENDING_SUBMISSION" | "SUBMITTED" | "UNDER_REVIEW" | "VERIFIED" | "REJECTED" | "WAIVED";
    reason: string;
    documentReviewId?: string;
    qualifiedReviewer?: boolean;
    evidenceExpiresAt?: Date;
    candidateInstructions?: string;
  },
) {
  const requirement = await tx.hrRecruitmentRequirement.findFirstOrThrow({
    where: { id: input.requirementId, handover: { organizationId: input.organizationId } },
  });
  await assertNamedHrHandoverAccess(tx, { ...input, handoverId: requirement.handoverId });
  const definition = await tx.hrRecruitmentRequirementDefinition.findFirstOrThrow({
    where: { id: requirement.definitionId, organizationId: input.organizationId, key: { in: [...eligibilityRequirementKeys] } },
  });
  if (input.to === "WAIVED") throw new Error("This workflow has no approved verification waiver policy.");
  if (definition.key === "IDENTITY" && input.to === "VERIFIED") {
    throw new Error("Identity must be formally verified against the current Stage 2 document in the Stage 2 identity review.");
  }
  const now = new Date();
  const evidence = input.to === "VERIFIED" ? await prepareRequirementVerification(tx, {
    ...input, handoverId: requirement.handoverId, key: definition.key, now,
  }) : null;
  const result = await tx.hrRecruitmentRequirement.updateMany({
    where: { id: requirement.id, version: input.expectedVersion },
    data: {
      status: input.to,
      evaluatedAt: now,
      evaluatedById: input.actorUserId,
      overrideReason: null,
      expiresAt: evidence?.expiresAt ?? null,
      ...(definition.key === "RIGHT_TO_WORK" && ["PENDING_SUBMISSION", "REJECTED"].includes(input.to) && input.candidateInstructions?.trim()
        ? { evidence: { candidateInstructions: input.candidateInstructions.trim() } }
        : {}),
      version: { increment: 1 },
    },
  });
  if (result.count !== 1) throw new Error("Requirement changed concurrently. Reload and try again.");
  if (evidence) await tx.hrRecruitmentEvidenceDecision.create({
    data: {
      ...evidence, organizationId: input.organizationId, requirementId: requirement.id,
      requirementVersion: input.expectedVersion + 1, actorUserId: input.actorUserId,
      verifiedAt: now, reason: input.reason,
    },
  });
  await appendHrAudit(tx, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    entityType: "HrRecruitmentRequirement",
    entityId: requirement.id,
    action: `hr.recruitment.requirement.${input.to.toLowerCase()}`,
    previousValues: { status: requirement.status, version: requirement.version },
    newValues: { status: input.to, version: requirement.version + 1 },
    reason: input.reason,
    correlationId: crypto.randomUUID(),
  });
}

export async function reassignHandoverOwner(
  tx: Client,
  input: {
    organizationId: string;
    handoverId: string;
    actorUserId: string;
    ownerUserId: string;
    expectedVersion: number;
    reason: string;
  },
) {
  const handover = await tx.hrRecruitmentHandover.findFirstOrThrow({ where: { id: input.handoverId, organizationId: input.organizationId } });
  const application = await tx.jobApplication.findFirstOrThrow({ where: { id: handover.applicationId, organizationId: input.organizationId, deletedAt: null } });
  if (!application.vacancyId) throw new Error("Assign a vacancy before reassigning HR.");
  await lockHrAuthority(tx, input.organizationId, application.vacancyId, true);
  const vacancy = await tx.hrVacancy.findFirstOrThrow({ where: { id: application.vacancyId, organizationId: input.organizationId } });
  const actor = await tx.hrUser.findFirstOrThrow({ where: { id: input.actorUserId, organizationId: input.organizationId, status: "ACTIVE", deletedAt: null }, include: { roles: { where: { revokedAt: null }, include: { role: true } } } });
  const primaryAdmin = await hasCurrentPrimaryAdminAuthority(tx, input, "handover.review");
  if (vacancy.createdById !== actor.id && !primaryAdmin) throw new Error("Only the vacancy creator or primary administrator may reassign responsible HR.");
  await tx.hrUser.findFirstOrThrow({
    where: { id: input.ownerUserId, organizationId: input.organizationId, status: "ACTIVE", deletedAt: null, roles: { some: { revokedAt: null, role: { organizationId: input.organizationId, key: { in: ["ADMIN", "HR_ADMIN"] } } } } },
  });
  const result = await tx.hrRecruitmentHandover.updateMany({
    where: { id: input.handoverId, organizationId: input.organizationId, version: input.expectedVersion },
    data: { ownerUserId: input.ownerUserId, version: { increment: 1 } },
  });
  if (result.count !== 1) throw new Error("Handover changed concurrently. Reload and try again.");
  await tx.hrVacancy.update({ where: { id: vacancy.id }, data: { responsibleHrUserId: input.ownerUserId } });
  await appendHrAudit(tx, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    entityType: "HrRecruitmentHandover",
    entityId: input.handoverId,
    action: "hr.recruitment.handover.reassigned",
    previousValues: { ownerUserId: handover.ownerUserId, responsibleHrUserId: vacancy.responsibleHrUserId },
    newValues: { ownerUserId: input.ownerUserId, vacancyId: vacancy.id, responsibleHrUserId: input.ownerUserId },
    reason: input.reason,
    correlationId: crypto.randomUUID(),
  });
}
