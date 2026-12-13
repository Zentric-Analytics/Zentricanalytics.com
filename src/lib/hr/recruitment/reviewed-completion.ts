import type { Prisma } from "@prisma/client";
import { appendHrAudit } from "../audit";
import { reconcileRecruitmentEmployment } from "./employment-handover";
import { assertFinalChecklist, FinalHiringBlocked, requirePrimaryFinalHiringAuthority } from "./final-hiring";
import { requireCurrentHandoverVerification } from "./verification-evidence";
import { assertRecruitmentStageAccess } from "./stage-access";
import { transferApprovedOnboardingProfile } from "./personal-handover";

/** Completes the reviewed eight-stage journey, not a second onboarding checklist.
 * Caller must use Serializable; any missing evidence rolls final approval back. */
export async function completeReviewedRecruitment(tx: Prisma.TransactionClient, input: {
  organizationId: string; applicationId: string; actorUserId: string;
}, checkpoint: (step: string) => void = () => {}, decisions?: {
  finalHrApprovalId: string;
}) {
  checkpoint('completion_authority');
  await assertRecruitmentStageAccess(tx, { ...input, stage: 8 });
  await requirePrimaryFinalHiringAuthority(tx, input);
  const employee = await tx.hrEmployee.findFirstOrThrow({ where: {
    organizationId: input.organizationId, recruitmentApplicationId: input.applicationId,
  } });
  const previous = await tx.hrPreHireConversion.findUnique({ where: { employeeId: employee.id } });
  if (previous) {
    if (previous.organizationId !== input.organizationId || previous.applicationId !== input.applicationId ||
        !previous.finalHrApprovalId) throw new FinalHiringBlocked("Existing conversion requires authorized reconciliation.");
    return previous;
  }
  if (!decisions) throw new FinalHiringBlocked("Record a primary administrator decision through final review.");
  checkpoint('handover_requirements');
  const handover = await tx.hrRecruitmentHandover.findFirstOrThrow({
    where: { organizationId: input.organizationId, applicationId: input.applicationId },
    include: { offerAcceptance: { include: { offer: { include: { acceptedVersion: true } } } } },
  });
  const terms = handover.offerAcceptance?.offer.acceptedVersion;
  await requireCurrentHandoverVerification(tx, { organizationId: input.organizationId, handoverId: handover.id });
  const decisionScope = { organizationId: input.organizationId, applicationId: input.applicationId, handoverId: handover.id };
  const hr = await tx.hrFinalHiringDecision.findFirst({ where: { ...decisionScope, id: decisions.finalHrApprovalId, kind: "PRIMARY" } });
  if (!terms || !hr?.checklistSubmissionId || hr.actorUserId !== input.actorUserId ||
      hr.offerVersionId !== terms.id || hr.offerAcceptanceId !== handover.offerAcceptanceId) {
    throw new FinalHiringBlocked("Conversion requires the primary administrator's decision on the current accepted terms.");
  }
  checkpoint('completed_stages');
  const application = await tx.jobApplication.findFirstOrThrow({ where: { id: input.applicationId, organizationId: input.organizationId, status: "Hired" },
    include: { stages: { include: { approvals: { orderBy: { createdAt: "desc" }, take: 1 } } } } });
  if (Array.from({ length: 8 }, (_, index) => index + 1).some(order => !application.stages.some(stage => stage.stageOrder === order && ["Approved", "Completed"].includes(stage.status)))) throw new Error("All eight recruitment stages must be complete.");
  const final = application.stages.find(stage => stage.stageOrder === 8)!;
  await assertFinalChecklist(tx, { stageId: final.id, submissionId: hr.checklistSubmissionId });
  const completedAt = final.approvedAt;
  if (!completedAt) throw new Error("Final approval timestamp is missing.");
  checkpoint('employment_recheck');
  await reconcileRecruitmentEmployment(tx, input);
  checkpoint('personal_profile_transfer');
  await transferApprovedOnboardingProfile(tx, input);
    if (!application.vacancyId) throw new Error("The accepted hire needs an attributable vacancy.");
    // Older conversions used Position capacity without writing filledOpenings.
    // Count both lineages before taking the vacancy opening in this transaction.
    const filled = await tx.$executeRaw`
      WITH historical AS (
        SELECT count(*)::int AS converted FROM "HrPreHireConversion" c
        JOIN "JobApplication" a ON a.id = c."applicationId" AND a."organizationId" = c."organizationId"
        WHERE c."organizationId" = ${input.organizationId} AND a."vacancyId" = ${application.vacancyId}
      )
      UPDATE "HrVacancy" v SET "filledOpenings" = GREATEST(v."filledOpenings", historical.converted) + 1,
        "updatedAt" = CURRENT_TIMESTAMP
      FROM historical
      WHERE v.id = ${application.vacancyId} AND v."organizationId" = ${input.organizationId}
        AND GREATEST(v."filledOpenings", historical.converted) < v."numberOfOpenings"
    `;
    if (filled !== 1) throw new FinalHiringBlocked("The vacancy has no remaining hiring capacity.");
  checkpoint('candidate_link');
  const link = await tx.hrCandidateEmployeeLink.findUnique({ where: { applicantId: application.applicantId } });
  if (link && (link.employeeId !== employee.id || link.applicationId !== application.id || link.organizationId !== input.organizationId)) throw new Error("Conflicting candidate identity link.");
  if (!link) await tx.hrCandidateEmployeeLink.create({ data: { organizationId: input.organizationId, applicantId: application.applicantId, employeeId: employee.id, applicationId: application.id } });
  checkpoint('conversion_create');
  const conversion = await tx.hrPreHireConversion.create({ data: { organizationId: input.organizationId, handoverId: handover.id,
    applicantId: application.applicantId, applicationId: application.id, employeeId: employee.id,
    idempotencyKey: `reviewed-completion:${application.id}`, convertedById: input.actorUserId,
    finalHrApprovalId: hr.id } });
  checkpoint('handover_complete');
  await tx.hrRecruitmentHandover.update({ where: { id: handover.id }, data: { status: "CONVERTED_TO_PRE_HIRE", approvedById: input.actorUserId, approvedAt: completedAt, version: { increment: 1 } } });
  await tx.jobApplication.update({ where: { id: application.id }, data: { recruitmentStatus: "TRANSFERRED_TO_HR", version: { increment: 1 } } });
  checkpoint('prehire_status');
  if (employee.employmentStatus === "DRAFT") {
    await tx.hrEmployee.update({ where: { id: employee.id }, data: { employmentStatus: "PRE_HIRE" } });
    await tx.hrEmployeeStatusHistory.create({ data: { organizationId: input.organizationId, employeeId: employee.id,
      previousStatus: "DRAFT", newStatus: "PRE_HIRE", effectiveAt: new Date(), reason: "Reviewed recruitment completed", changedById: input.actorUserId } });
  }
  await appendHrAudit(tx, { organizationId: input.organizationId, actorUserId: input.actorUserId, entityType: "HrEmployee", entityId: employee.id,
    action: "hr.recruitment.reviewed_flow.completed", newValues: { applicationId: application.id, conversionId: conversion.id },
    reason: "Primary administrator decision converted the reviewed candidate into a pre-hire" });
  return conversion;
}
