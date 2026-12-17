import { employeeDateAnchor, isContractualOffer } from "./employment-start";
import type { Prisma } from "@prisma/client";
import { appendHrAudit } from "../audit";
import { assertRecruitmentStageAccess } from "./stage-access";

/** Reconcile accepted terms into the existing identity. Call in a serializable
 * transaction. This is not an employment-activation or account-creation action. */
export async function reconcileRecruitmentEmployment(tx: Prisma.TransactionClient, input: {
  organizationId: string; applicationId: string; actorUserId: string;
}) {
  await assertRecruitmentStageAccess(tx, { ...input, stage: 8 });
  const application = await tx.jobApplication.findFirstOrThrow({
    where: { id: input.applicationId, organizationId: input.organizationId, deletedAt: null, status: "Hired",
      stages: { some: { stageOrder: 8, status: "Approved" } } },
  });
  const employee = await tx.hrEmployee.findFirstOrThrow({
    where: { recruitmentApplicationId: application.id, organizationId: input.organizationId },
  });
  const offer = await tx.hrRecruitmentOffer.findFirstOrThrow({
    where: { applicationId: application.id, organizationId: input.organizationId, status: "ACCEPTED" },
    include: { acceptedVersion: true, approvals: true },
  });
  const terms = offer.acceptedVersion;
  const acceptance = terms ? await tx.hrRecruitmentOfferAcceptance.findUnique({ where: { offerVersionId: terms.id } }) : null;
  if (!terms || acceptance?.offerId !== offer.id || acceptance.offerVersionId !== terms.id ||
      acceptance.applicantId !== application.applicantId ||
      !offer.approvals.some(approval => approval.offerVersionId === terms.id && approval.decision === "APPROVED")) {
    throw new Error("An approved, accepted offer version for this applicant is required.");
  }
  if (!["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN", "TEMPORARY"].includes(terms.employmentType) ||
      !["ONSITE", "HYBRID", "REMOTE"].includes(terms.workMode)) throw new Error("Unsupported accepted employment terms.");
  if (!isContractualOffer(terms)) {
    throw new Error("The accepted Offer lacks exact contractual start terms.");
  }
  const startDate = employeeDateAnchor(terms);
  if (!startDate) throw new Error("The accepted Offer lacks a usable contractual employment date.");
  if ((employee.startDate && employee.startDate.getTime() !== startDate?.getTime()) ||
      (employee.hireDate && employee.hireDate.getTime() !== startDate?.getTime()) ||
      (employee.workMode && employee.workMode !== terms.workMode)) {
    throw new Error("Existing employment details conflict with the accepted offer. Use governed HR review.");
  }
  const alreadyCurrent = employee.startDate?.getTime() === startDate.getTime() &&
    employee.hireDate?.getTime() === startDate.getTime() && employee.workMode === terms.workMode;
  let result = employee;
  if (!alreadyCurrent) {
    if (!["DRAFT", "PRE_HIRE", "ONBOARDING"].includes(employee.employmentStatus)) {
      throw new Error("Only an unactivated employee may have recruitment details reconciled.");
    }
    result = await tx.hrEmployee.update({ where: { id: employee.id }, data: {
      hireDate: startDate, startDate, workMode: terms.workMode as "ONSITE" | "HYBRID" | "REMOTE",
    } });
    await appendHrAudit(tx, { organizationId: input.organizationId, actorUserId: input.actorUserId, entityType: "HrEmployee", entityId: employee.id,
      action: "hr.recruitment.employment_reconciled", newValues: { applicationId: application.id, offerVersionId: terms.id },
      reason: "Exact accepted employment terms linked to the employee record",
    });
  }

  // A governed-start review is recoverable only when the latest activation
  // attempt identifies that exact blocker. Preserve attempts and all unrelated
  // review holds. This runs in the same transaction as the reconciliation.
  const latestAttempt = await tx.hrRecruitmentActivationAttempt.findFirst({
    where: { organizationId: input.organizationId, employeeId: employee.id },
    orderBy: { attemptNumber: "desc" }, select: { reasonCode: true },
  });
  if (latestAttempt?.reasonCode === "GOVERNED_START_RECONCILIATION_REQUIRED") {
    const released = await tx.hrRecruitmentActivation.updateMany({
      where: { organizationId: input.organizationId, employeeId: employee.id,
        employeeActivatedAt: null, disposition: "REVIEW_REQUIRED" },
      data: { disposition: null, nextAttemptAt: new Date(), automaticRetries: 0 },
    });
    if (released.count === 1) await appendHrAudit(tx, { organizationId: input.organizationId, actorUserId: input.actorUserId,
      entityType: "HrEmployee", entityId: employee.id, action: "hr.recruitment.activation_review_released",
      newValues: { applicationId: application.id, reasonCode: latestAttempt.reasonCode },
      reason: "Successful reconciliation cleared the exact governed-start activation hold; the scheduled worker will reevaluate readiness.",
    });
  }
  return { employee: result, status: alreadyCurrent ? "ALREADY_CURRENT" as const : "RECONCILED" as const };
}
