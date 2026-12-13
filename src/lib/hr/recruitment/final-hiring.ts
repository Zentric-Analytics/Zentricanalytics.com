import { isContractualOffer } from "./employment-start";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@prisma/client";
import { stage8ChecklistKeys } from "@/lib/hiring";
import { hasCurrentPrimaryAdminAuthority } from "../permissions/primary-admin";
import { requireApprovedAgreementRevision } from "./agreement-revisions";
import { OfferAmendmentError, requireNoIssuedOfferAmendment } from "./offer-amendments";
import { requireCurrentScreeningResolution } from "./screening-progress";
import { HandoverEvidenceBlocked, requireCurrentHandoverVerification } from "./verification-evidence";

type Case = { organizationId: string; applicationId: string };
type Actor = Case & { actorUserId: string };
type Tx = Prisma.TransactionClient;

export class FinalHiringBlocked extends Error {}

export async function lockFinalHiringCase(tx: Tx, scope: Case) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "JobApplication"
    WHERE id = ${scope.applicationId} AND "organizationId" = ${scope.organizationId} AND "deletedAt" IS NULL FOR UPDATE`;
  if (rows.length !== 1) throw new FinalHiringBlocked("Scoped hiring application is unavailable.");
}

export async function requirePrimaryFinalHiringAuthority(tx: Tx, actor: Actor) {
  if (!(await hasCurrentPrimaryAdminAuthority(tx, actor, "recruitment.admin"))) {
    throw new FinalHiringBlocked("Final hiring requires the current primary administrator.");
  }
  const enrolled = await tx.hrUser.findFirst({
    where: { id: actor.actorUserId, organizationId: actor.organizationId, deletedAt: null,
      mfaEnabled: true, mfaSecretEncrypted: { not: null } },
    select: { id: true },
  });
  if (!enrolled) throw new FinalHiringBlocked("Final hiring requires the primary administrator's MFA enrollment.");
}

export async function finalHiringSnapshot(tx: Tx, scope: Case, alreadyConverted = false) {
  const contractualHold = await tx.hrRecruitmentException.findFirst({
    where: { organizationId: scope.organizationId, applicationId: scope.applicationId,
      kind: "CONTRACT_WITHDRAWAL_REVIEW", status: "HELD_FOR_CONTRACT_REVIEW" },
    select: { id: true },
  });
  if (contractualHold) throw new FinalHiringBlocked("Formal contract review is required before hiring can continue.");
  try {
    await requireNoIssuedOfferAmendment(tx, scope);
  } catch (error) {
    if (error instanceof OfferAmendmentError) throw new FinalHiringBlocked(error.message);
    throw error;
  }
  const application = await tx.jobApplication.findFirst({
    where: { id: scope.applicationId, organizationId: scope.organizationId, deletedAt: null },
    include: { stages: {
      orderBy: { stageOrder: "asc" },
      include: { submissions: { orderBy: { version: "desc" }, take: 1 },
        approvals: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1 } },
    } },
  });
  const stage8 = application?.stages.find((stage) => stage.stageOrder === 8);
  if (!application?.vacancyId || !stage8 || application.currentStageOrder !== 8 ||
      (alreadyConverted ? application.status !== "Hired" : application.status !== "Final Review") ||
      (alreadyConverted ? stage8.status !== "Approved" : !["Available", "Correction Requested"].includes(stage8.status))) {
    throw new FinalHiringBlocked("The current case is not available for the requested final hiring decision.");
  }
  const priorStages = application.stages.filter(({ stageOrder }) => stageOrder >= 1 && stageOrder <= 7);
  if (new Set(priorStages.map(({ stageOrder }) => stageOrder)).size !== 7 ||
      priorStages.some(({ status }) => status !== "Approved" && status !== "Completed")) {
    throw new FinalHiringBlocked("Stages 1 through 7 must be complete.");
  }
  const handover = await tx.hrRecruitmentHandover.findFirst({
    where: { organizationId: scope.organizationId, applicationId: scope.applicationId,
      status: { in: alreadyConverted ? ["CONVERTED_TO_PRE_HIRE"] : ["IN_REVIEW", "APPROVED", "PENDING_HR_REVIEW"] } },
    include: { offerAcceptance: { include: { offer: { include: { acceptedVersion: true, approvals: true } } } } },
  });
  const acceptance = handover?.offerAcceptance;
  const offer = acceptance?.offer;
  const terms = offer?.acceptedVersion;
  const offerApproval = offer?.approvals.find((approval) => approval.offerVersionId === terms?.id && approval.decision === "APPROVED");
  if (!handover || !offerApproval || !terms?.startKind || (!terms.startWorksiteId && !isContractualOffer(terms)) || !acceptance || !offer ||
      offer.status !== "ACCEPTED" || offer.applicationId !== application.id || offer.organizationId !== scope.organizationId ||
      acceptance.applicantId !== application.applicantId || acceptance.offerVersionId !== terms.id) {
    throw new FinalHiringBlocked("Current exact approved and accepted offer terms are required.");
  }
  const agreement = await requireApprovedAgreementRevision(tx, { ...scope, offerVersionId: terms.id });
  const priorEvidence = priorStages.map((stage) => {
    const approval = stage.approvals[0];
    const submission = stage.submissions[0];
    if (stage.stageOrder !== 4 && (!approval || approval.action !== "Approved" ||
        (submission && approval.reviewedSubmissionId !== submission.id))) {
      throw new FinalHiringBlocked("A prior stage lacks a decision on its exact current submission.");
    }
    return { stage: stage.stageOrder, approvalId: approval?.id ?? null, submissionId: submission?.id ?? null };
  });
  const latestRework = await tx.stageApproval.findFirst({
    where: { stageId: stage8.id, action: { in: ["Correction Requested", "Rejected"] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true },
  });
  const verification = await requireCurrentHandoverVerification(tx, { ...scope, handoverId: handover.id }).catch(error => {
    if (error instanceof HandoverEvidenceBlocked) throw new FinalHiringBlocked(error.message);
    throw error;
  });
  const screeningWaiverDecisionIds = await requireCurrentScreeningResolution(tx, scope);
  const evidence = {
    applicantId: application.applicantId, applicationId: application.id, handoverId: handover.id,
    offerVersionId: terms.id, offerAcceptanceId: acceptance.id, offerApprovalId: offerApproval.id,
    agreement, priorEvidence, latestReworkId: latestRework?.id ?? null,
    ...(screeningWaiverDecisionIds.length ? { screeningWaiverDecisionIds } : {}),
    ...verification,
  };
  return {
    terms, stage8, evidence,
    evidenceDigest: createHash("sha256").update(JSON.stringify(evidence)).digest("hex"),
  };
}

export async function recordPrimaryHiringDecision(tx: Tx, actor: Actor, checklistSubmissionId: string,
  snapshot: Awaited<ReturnType<typeof finalHiringSnapshot>>) {
  await requirePrimaryFinalHiringAuthority(tx, actor);
  return tx.hrFinalHiringDecision.create({ data: {
    ...actor, kind: "PRIMARY", ownerRevision: 0, checklistSubmissionId,
    handoverId: snapshot.evidence.handoverId, offerVersionId: snapshot.evidence.offerVersionId,
    offerAcceptanceId: snapshot.evidence.offerAcceptanceId, evidence: snapshot.evidence, evidenceDigest: snapshot.evidenceDigest,
  } });
}

export async function assertFinalChecklist(tx: Tx, input: { stageId: string; submissionId: string }) {
  const submission = await tx.stageSubmission.findFirst({
    where: { id: input.submissionId, stageId: input.stageId, status: "Approved" },
  });
  const payload = submission?.payload as { checklistVersion?: unknown; confirmed?: Record<string, unknown> } | undefined;
  const historical = payload?.checklistVersion === 1 && payload.confirmed?.payrollStatutoryHandlingReviewed === true;
  if ((!historical && payload?.checklistVersion !== 2) || !stage8ChecklistKeys.every((key) => payload.confirmed?.[key] === true)) {
    throw new FinalHiringBlocked("A complete current final HR checklist is required.");
  }
}

export async function requireFinalizedRecruitmentConversionAuthority(tx: Tx, input: Case & { employeeId: string }) {
  const { organizationId, applicationId, employeeId } = input;
  const conversion = await tx.hrPreHireConversion.findFirst({
    where: { organizationId, applicationId, employeeId }, include: { companyApproval: true, finalHrApproval: true },
  });
  const company = conversion?.companyApproval;
  const hr = conversion?.finalHrApproval;
  if (!conversion || !hr?.checklistSubmissionId || hr.actorUserId !== conversion.convertedById ||
      hr.organizationId !== organizationId || hr.applicationId !== applicationId || hr.handoverId !== conversion.handoverId) {
    throw new FinalHiringBlocked("Conversion lacks an attributable final hiring decision.");
  }
  const snapshot = await finalHiringSnapshot(tx, { organizationId, applicationId }, true);
  const { evidence } = snapshot;
  const history = hr.evidence as unknown as typeof evidence;
  const primaryMatches = hr.kind === "PRIMARY" && !company && snapshot.evidenceDigest === hr.evidenceDigest;
  const historicalMatches = hr.kind === "FINAL_HR" && company?.kind === "COMPANY" &&
      company.actorUserId !== hr.actorUserId && company.organizationId === organizationId &&
      company.applicationId === applicationId && company.handoverId === conversion.handoverId &&
      company.evidenceDigest === hr.evidenceDigest && company.offerVersionId === hr.offerVersionId &&
      company.offerAcceptanceId === hr.offerAcceptanceId &&
      history?.offerVersionId === evidence.offerVersionId && history.offerAcceptanceId === evidence.offerAcceptanceId &&
      history.offerApprovalId === evidence.offerApprovalId && history.handoverId === evidence.handoverId &&
      history.applicationId === evidence.applicationId && history.applicantId === evidence.applicantId &&
      history.latestReworkId === evidence.latestReworkId && isDeepStrictEqual(history.agreement, evidence.agreement) &&
      isDeepStrictEqual(history.priorEvidence, evidence.priorEvidence) &&
      JSON.stringify(history.screeningWaiverDecisionIds ?? []) === JSON.stringify(evidence.screeningWaiverDecisionIds ?? []) &&
      JSON.stringify(history.inspectionIds) === JSON.stringify(evidence.inspectionIds) &&
      evidence.decisionIds.every(id => history.decisionIds?.includes(id));
  if ((!primaryMatches && !historicalMatches) || hr.offerVersionId !== evidence.offerVersionId ||
      hr.offerAcceptanceId !== evidence.offerAcceptanceId) {
    throw new FinalHiringBlocked("The current hiring evidence requires reconciliation before employee access.");
  }
  await assertFinalChecklist(tx, { stageId: snapshot.stage8.id, submissionId: hr.checklistSubmissionId });
  return conversion;
}
