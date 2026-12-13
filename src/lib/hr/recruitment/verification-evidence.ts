import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { appendHrAudit } from "../audit";
import { requireCurrentDocumentInspection } from "./document-inspection";

const documentRule = z.object({
  documentKinds: z.array(z.string().trim().min(1)).min(1),
  validityDays: z.number().int().positive(),
});
const verificationRules = z.object({ IDENTITY: documentRule, RIGHT_TO_WORK: documentRule });
const isJurisdictionRequirement = (key: string): key is keyof z.infer<typeof verificationRules> =>
  key === "IDENTITY" || key === "RIGHT_TO_WORK";

export class HandoverEvidenceBlocked extends Error {}

type Scope = { organizationId: string; handoverId: string };

async function currentPolicy(tx: Prisma.TransactionClient, scope: Scope, now: Date) {
  const handover = await tx.hrRecruitmentHandover.findFirstOrThrow({
    where: { id: scope.handoverId, organizationId: scope.organizationId },
    include: { offerAcceptance: { include: { offer: { include: { acceptedVersion: true } } } } },
  });
  const terms = handover.offerAcceptance.offer.acceptedVersion;
  if (!terms || terms.id !== handover.offerAcceptance.offerVersionId) {
    throw new HandoverEvidenceBlocked("Current accepted offer terms are required for eligibility review.");
  }
  const worksite = terms.startWorksiteId && terms.legalEntityId ? await tx.hrLocation.findFirst({
    where: {
      id: terms.startWorksiteId, legalEntityId: terms.legalEntityId, organizationId: scope.organizationId,
      status: "ACTIVE", effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
    },
    select: { countryCode: true },
  }) : null;
  const countryCode = terms.employerName ? terms.workplaceCountry : worksite?.countryCode;
  if (!countryCode) throw new HandoverEvidenceBlocked("The accepted workplace jurisdiction is unresolved.");
  const policies = await tx.hrRecruitmentVerificationPolicy.findMany({
    where: {
      organizationId: scope.organizationId, countryCode, legalEntityId: terms.legalEntityId,
      approvedById: { not: null }, approvedAt: { lte: now }, effectiveFrom: { lte: now },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
    },
    take: 2,
  });
  if (policies.length !== 1) throw new HandoverEvidenceBlocked("One approved effective jurisdiction policy is required.");
  const rules = verificationRules.safeParse(policies[0].rules);
  if (!rules.success) throw new HandoverEvidenceBlocked("The approved jurisdiction policy has unresolved evidence rules.");
  return { policy: policies[0], rules: rules.data };
}

async function currentPayrollEvidence(tx: Prisma.TransactionClient, scope: Scope) {
  const handover = await tx.hrRecruitmentHandover.findFirstOrThrow({
    where: { id: scope.handoverId, organizationId: scope.organizationId },
  });
  const stage = await tx.hiringStage.findFirst({
    where: { applicationId: handover.applicationId, stageOrder: 6, status: "Approved" },
    include: {
      submissions: { orderBy: { version: "desc" }, take: 1, include: { signature: true } },
      approvals: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1 },
    },
  });
  const submission = stage?.submissions[0];
  const approval = stage?.approvals[0];
  if (!submission?.signature?.confirmed || !approval || approval.action !== "Approved" ||
      approval.reviewedSubmissionId !== submission.id) {
    throw new HandoverEvidenceBlocked("Current signed payroll evidence and exact Stage 6 approval are required.");
  }
  return { submissionId: submission.id, stageApprovalId: approval.id };
}

export async function prepareRequirementVerification(tx: Prisma.TransactionClient, input: Scope & {
  key: string; actorUserId: string; documentReviewId?: string; now: Date;
}) {
  if (input.key === "PAYROLL_DETAILS") return { ...await currentPayrollEvidence(tx, input), expiresAt: null };
  if (!isJurisdictionRequirement(input.key) || !input.documentReviewId) {
    throw new HandoverEvidenceBlocked("This requirement needs an approved, attributable evidence method.");
  }
  const { policy, rules } = await currentPolicy(tx, input, input.now);
  const review = await tx.hrRecruitmentDocumentReview.findFirst({
    where: {
      id: input.documentReviewId, handoverId: input.handoverId, reviewScope: "HR", status: "VERIFIED",
      replacedById: null, reviewedById: input.actorUserId, inspectionId: { not: null },
    },
  });
  if (!review?.inspectionId) throw new HandoverEvidenceBlocked("Verify the exact current document before using it as eligibility evidence.");
  const { inspection, document } = await requireCurrentDocumentInspection(tx, {
    organizationId: input.organizationId, handoverId: input.handoverId,
    uploadedDocumentId: review.uploadedDocumentId, documentVersion: review.documentVersion,
    inspectionId: review.inspectionId, actorUserId: input.actorUserId,
  });
  const rule = rules[input.key];
  if (!rule.documentKinds.includes(document.kind)) throw new HandoverEvidenceBlocked("The approved policy does not allow this evidence for the requirement.");
  const expiresAt = new Date(Math.min(
    input.now.getTime() + rule.validityDays * 86_400_000, policy.effectiveTo?.getTime() ?? Infinity,
  ));
  if (!Number.isFinite(expiresAt.getTime())) throw new HandoverEvidenceBlocked("The approved evidence expiry cannot be represented.");
  return { policyId: policy.id, inspectionId: inspection.id, expiresAt };
}

export async function requireCurrentHandoverVerification(tx: Prisma.TransactionClient, scope: Scope, now = new Date()) {
  const { policy, rules } = await currentPolicy(tx, scope, now);
  const definitions = await tx.hrRecruitmentRequirementDefinition.findMany({
    where: { organizationId: scope.organizationId, active: true },
  });
  const requirements = await tx.hrRecruitmentRequirement.findMany({
    where: { handoverId: scope.handoverId, handover: { organizationId: scope.organizationId } }, orderBy: { id: "asc" },
  });
  const reviewRows = await tx.hrRecruitmentDocumentReview.findMany({
    where: { handoverId: scope.handoverId, reviewScope: "HR", replacedById: null }, orderBy: { id: "asc" },
  });
  const currentReviews = new Map<string, Awaited<ReturnType<typeof requireCurrentDocumentInspection>>>();
  for (const review of reviewRows) {
    if (review.status !== "VERIFIED" || !review.inspectionId || !review.reviewedById) {
      throw new HandoverEvidenceBlocked("An exact HR document review remains unresolved.");
    }
    const proof = await requireCurrentDocumentInspection(tx, {
      ...scope, uploadedDocumentId: review.uploadedDocumentId, documentVersion: review.documentVersion,
      inspectionId: review.inspectionId, actorUserId: review.reviewedById,
    });
    currentReviews.set(proof.inspection.id, proof);
  }
  const requiredDefinitions = definitions.filter((definition) => definition.blocking || isJurisdictionRequirement(definition.key));
  if (!["IDENTITY", "RIGHT_TO_WORK"].every((key) => requiredDefinitions.some((item) => item.key === key))) {
    throw new HandoverEvidenceBlocked("Mandatory identity and right-to-work definitions are required.");
  }
  const decisionIds: string[] = [];
  for (const definition of requiredDefinitions.sort((a, b) => a.key.localeCompare(b.key))) {
    const requirement = requirements.find((row) => row.definitionId === definition.id);
    if (!requirement || requirement.status !== "VERIFIED" || (requirement.expiresAt && requirement.expiresAt <= now)) {
      throw new HandoverEvidenceBlocked("A mandatory eligibility requirement is unresolved or expired.");
    }
    const decision = await tx.hrRecruitmentEvidenceDecision.findFirst({
      where: { organizationId: scope.organizationId, requirementId: requirement.id, requirementVersion: requirement.version },
    });
    if (!decision || (decision.expiresAt && decision.expiresAt <= now)) {
      throw new HandoverEvidenceBlocked("A mandatory verification has no current attributable evidence.");
    }
    if (isJurisdictionRequirement(definition.key)) {
      const proof = decision.inspectionId ? currentReviews.get(decision.inspectionId) : undefined;
      if (decision.policyId !== policy.id || !decision.expiresAt || !proof ||
          decision.actorUserId !== proof.inspection.actorUserId || !rules[definition.key].documentKinds.includes(proof.document.kind)) {
        throw new HandoverEvidenceBlocked("Jurisdiction evidence has expired, changed or requires a new review.");
      }
    } else if (definition.key === "PAYROLL_DETAILS") {
      const payroll = await currentPayrollEvidence(tx, scope);
      if (decision.submissionId !== payroll.submissionId || decision.stageApprovalId !== payroll.stageApprovalId) {
        throw new HandoverEvidenceBlocked("Payroll evidence was superseded.");
      }
    } else {
      throw new HandoverEvidenceBlocked("A mandatory requirement has no approved evidence method.");
    }
    decisionIds.push(decision.id);
  }
  return { policyId: policy.id, decisionIds, inspectionIds: [...currentReviews.keys()].sort() };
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
