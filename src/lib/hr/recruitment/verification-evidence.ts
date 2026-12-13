import type { Prisma } from "@prisma/client";
import { appendHrAudit } from "../audit";
import { requireCurrentDocumentInspection } from "./document-inspection";

export class HandoverEvidenceBlocked extends Error {}
type Scope = { organizationId: string; handoverId: string };
export const eligibilityRequirementKeys = ["IDENTITY", "RIGHT_TO_WORK"] as const;

export async function prepareRequirementVerification(tx: Prisma.TransactionClient, input: Scope & {
  key: string; actorUserId: string; documentReviewId?: string; now: Date;
  qualifiedReviewer?: boolean; reason: string; evidenceExpiresAt?: Date;
}) {
  if (!eligibilityRequirementKeys.some((key) => key === input.key) || !input.documentReviewId ||
      !input.qualifiedReviewer || input.reason.trim().length < 10) {
    throw new HandoverEvidenceBlocked("Record the case-specific verification basis, confirm your qualification and select the exact reviewed evidence.");
  }
  const permission = await tx.$queryRaw<{ id: string }[]>`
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
    } catch {
      throw new HandoverEvidenceBlocked("The exact reviewed document is no longer current.");
    }
  }
  const decisionIds: string[] = [];
  for (const key of eligibilityRequirementKeys) {
    const definition = definitions.find((candidate) => candidate.key === key);
    const requirement = requirements.find((row) => row.definitionId === definition?.id);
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
