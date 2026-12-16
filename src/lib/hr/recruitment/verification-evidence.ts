import type { Prisma } from "@prisma/client";
import { appendHrAudit } from "../audit";
import { DocumentInspectionBlocked, requireCurrentDocumentInspection } from "./document-inspection";
import { currentStage2IdentityVerification } from "./stage2-identity";
import { hasCurrentPrimaryAdminAuthority } from "../permissions/primary-admin";

export class HandoverEvidenceBlocked extends Error {}
type Scope = { organizationId: string; handoverId: string };
export const eligibilityRequirementKeys = ["IDENTITY", "RIGHT_TO_WORK"] as const;

export async function requireApplicationHandoverVerification(
  tx: Prisma.TransactionClient,
  input: { organizationId: string; applicationId: string },
) {
  const handover = await tx.hrRecruitmentHandover.findFirst({
    where: { organizationId: input.organizationId, applicationId: input.applicationId },
    select: { id: true },
  });
  if (!handover) throw new HandoverEvidenceBlocked("The HR handover and its eligibility requirements are not available.");
  return requireCurrentHandoverVerification(tx, { organizationId: input.organizationId, handoverId: handover.id });
}

export async function prepareRequirementVerification(tx: Prisma.TransactionClient, input: Scope & {
  key: string; actorUserId: string; documentReviewId?: string; now: Date;
  qualifiedReviewer?: boolean; reason: string; evidenceExpiresAt?: Date;
}) {
  if (!eligibilityRequirementKeys.some((key) => key === input.key) || !input.documentReviewId ||
      !input.qualifiedReviewer || input.reason.trim().length < 10) {
    throw new HandoverEvidenceBlocked("Record the case-specific verification basis, confirm your qualification and select the exact reviewed evidence.");
  }
  const primaryAdmin = await hasCurrentPrimaryAdminAuthority(tx, input, "document.verify");
  const permission = primaryAdmin ? [{ id: "primary-admin" }] : await tx.$queryRaw<{ id: string }[]>`
    SELECT ur.id FROM "HrUserRole" ur JOIN "HrUser" u ON u.id = ur."userId"
    JOIN "HrRole" r ON r.id = ur."roleId" AND r."organizationId" = u."organizationId"
    JOIN "HrRolePermission" rp ON rp."roleId" = r.id
    JOIN "HrPermission" p ON p.id = rp."permissionId" AND p."organizationId" = u."organizationId"
    WHERE u.id = ${input.actorUserId} AND u."organizationId" = ${input.organizationId}
      AND u.status = 'ACTIVE' AND u."deletedAt" IS NULL AND ur."revokedAt" IS NULL
      AND r.key IN ('ADMIN', 'HR_ADMIN') AND p.key = 'document.verify'
    FOR SHARE OF u, ur, r, rp, p`;
  if (!permission.length) throw new HandoverEvidenceBlocked("Current document verification authority is required.");
  const expiresAt = input.evidenceExpiresAt ?? null;
  if (expiresAt && (!Number.isFinite(expiresAt.getTime()) || expiresAt <= input.now)) {
    throw new HandoverEvidenceBlocked("Enter a future expiry when this verification expires.");
  }
  const review = await tx.hrRecruitmentDocumentReview.findFirst({
    where: {
      id: input.documentReviewId, handoverId: input.handoverId, reviewScope: "HR", status: "VERIFIED",
      replacedById: null, reviewedById: input.actorUserId, inspectionId: { not: null },
      handover: { organizationId: input.organizationId },
    },
  });
  if (!review?.inspectionId) throw new HandoverEvidenceBlocked("Verify the exact current document before using it as eligibility evidence.");
  const { inspection } = await requireCurrentDocumentInspection(tx, {
    organizationId: input.organizationId, handoverId: input.handoverId,
    uploadedDocumentId: review.uploadedDocumentId, documentVersion: review.documentVersion,
    inspectionId: review.inspectionId, actorUserId: input.actorUserId,
  });
  return { inspectionId: inspection.id, expiresAt };
}

export async function requireCurrentHandoverVerification(tx: Prisma.TransactionClient, scope: Scope, now = new Date()) {
  const handover = await tx.hrRecruitmentHandover.findFirst({
    where: { id: scope.handoverId, organizationId: scope.organizationId }, select: { applicationId: true },
  });
  if (!handover) throw new HandoverEvidenceBlocked("The scoped HR handover is unavailable.");
  const definitions = await tx.hrRecruitmentRequirementDefinition.findMany({
    where: { organizationId: scope.organizationId, key: { in: [...eligibilityRequirementKeys] } },
  });
  const requirements = await tx.hrRecruitmentRequirement.findMany({
    where: { handoverId: scope.handoverId, handover: { organizationId: scope.organizationId } },
  });
  const reviewRows = await tx.hrRecruitmentDocumentReview.findMany({
    where: { handoverId: scope.handoverId, reviewScope: "HR", replacedById: null,
      handover: { organizationId: scope.organizationId } },
  });
  const stage2Identity = await currentStage2IdentityVerification(tx,
    { organizationId: scope.organizationId, applicationId: handover.applicationId }, { checkAvailability: true });
  const currentReviews = new Map<string, string>();
  for (const review of reviewRows) {
    if (review.status !== "VERIFIED" || !review.inspectionId || !review.reviewedById) {
      throw new HandoverEvidenceBlocked("An exact HR document review remains unresolved.");
    }
    try {
      const proof = await requireCurrentDocumentInspection(tx, {
        ...scope, uploadedDocumentId: review.uploadedDocumentId, documentVersion: review.documentVersion,
        inspectionId: review.inspectionId, actorUserId: review.reviewedById,
      });
      currentReviews.set(proof.inspection.id, proof.inspection.actorUserId);
    } catch (error) {
      if (error instanceof DocumentInspectionBlocked) throw new HandoverEvidenceBlocked("The exact reviewed document is no longer current.");
      throw error;
    }
  }
  const decisionIds: string[] = [];
  for (const key of eligibilityRequirementKeys) {
    const definition = definitions.find((candidate) => candidate.key === key);
    const requirement = requirements.find((row) => row.definitionId === definition?.id);
    if (key === "IDENTITY") {
      if (!requirement || requirement.status !== "VERIFIED" || (requirement.expiresAt && requirement.expiresAt <= now)) {
        throw new HandoverEvidenceBlocked("Current Stage 2 identity verification is unresolved or expired.");
      }
      const verification = stage2Identity.verification;
      const evidence = requirement.evidence && typeof requirement.evidence === "object" && !Array.isArray(requirement.evidence)
        ? requirement.evidence as Record<string, unknown> : {};
      if (!verification || evidence.verificationEventId !== verification.verificationEventId ||
          evidence.stageSubmissionId !== stage2Identity.stageSubmissionId ||
          requirement.evaluatedById !== verification.reviewedByUserId ||
          (requirement.expiresAt?.toISOString() ?? null) !== (verification.expiresAt?.toISOString() ?? null)) {
        throw new HandoverEvidenceBlocked("Current Stage 2 identity verification evidence is unresolved, stale, or unavailable.");
      }
      decisionIds.push(verification.verificationEventId!);
      const identityInspectionId = (await tx.hrAuditEvent.findFirst({
        where: { id: verification.verificationEventId, organizationId: scope.organizationId,
          entityType: "JobApplication", entityId: handover.applicationId, action: "hr.recruitment.stage2_identity_verification_decided" },
        select: { newValues: true },
      }));
      const inspectionEventId = identityInspectionId?.newValues && typeof identityInspectionId.newValues === "object" && !Array.isArray(identityInspectionId.newValues)
        ? (identityInspectionId.newValues as Record<string, unknown>).inspectionEventId : null;
      if (typeof inspectionEventId === "string") currentReviews.set(inspectionEventId, verification.reviewedByUserId ?? "");
      continue;
    }
    if (!requirement || requirement.status !== "VERIFIED" || (requirement.expiresAt && requirement.expiresAt <= now)) {
      throw new HandoverEvidenceBlocked("A mandatory eligibility requirement is unresolved or expired.");
    }
    const decision = await tx.hrRecruitmentEvidenceDecision.findFirst({
      where: { organizationId: scope.organizationId, requirementId: requirement.id, requirementVersion: requirement.version },
    });
    if (!decision?.inspectionId || currentReviews.get(decision.inspectionId) !== decision.actorUserId ||
        (decision.expiresAt && decision.expiresAt <= now)) {
      throw new HandoverEvidenceBlocked("A mandatory verification has no current attributable evidence.");
    }
    decisionIds.push(decision.id);
  }
  return { decisionIds, inspectionIds: [...currentReviews.keys()].sort() };
}

export async function invalidateDocumentVerification(tx: Prisma.TransactionClient, scope: Scope & {
  uploadedDocumentId: string; documentVersion: number; actorUserId?: string;
}) {
  const inspections = await tx.hrRecruitmentDocumentInspection.findMany({
    where: {
      organizationId: scope.organizationId, handoverId: scope.handoverId,
      uploadedDocumentId: scope.uploadedDocumentId, documentVersion: scope.documentVersion,
    }, select: { id: true },
  });
  if (!inspections.length) return;
  const decisions = await tx.hrRecruitmentEvidenceDecision.findMany({
    where: { organizationId: scope.organizationId, inspectionId: { in: inspections.map(({ id }) => id) } },
  });
  for (const decision of decisions) {
    const result = await tx.hrRecruitmentRequirement.updateMany({
      where: { id: decision.requirementId, handoverId: scope.handoverId, version: decision.requirementVersion, status: "VERIFIED" },
      data: { status: "UNDER_REVIEW", expiresAt: null, version: { increment: 1 } },
    });
    if (result.count) await appendHrAudit(tx, {
      organizationId: scope.organizationId, actorUserId: scope.actorUserId, entityType: "HrRecruitmentRequirement",
      entityId: decision.requirementId, action: "hr.recruitment.requirement.evidence_superseded",
      newValues: { supersededDecisionId: decision.id, status: "UNDER_REVIEW" },
      reason: "The exact supporting document was replaced or returned for correction",
    });
  }
}
