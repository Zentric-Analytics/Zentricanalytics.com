import { isContractualOffer } from "./employment-start";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { stage8ChecklistKeys } from "@/lib/hiring";
import { canAuthorizeFinalHiring } from "../permissions/primary-admin";
import { AgreementRevisionBlocked, requireApprovedAgreementRevision } from "./agreement-revisions";
import { OfferAmendmentError, requireNoIssuedOfferAmendment } from "./offer-amendments";
import { requireCurrentScreeningResolution, ScreeningOutstandingError } from "./screening-progress";
import { HandoverEvidenceBlocked, requireCurrentHandoverVerification } from "./verification-evidence";

type Case = { organizationId: string; applicationId: string };
type Actor = Case & { actorUserId: string };
type Tx = Prisma.TransactionClient;

export type FinalHiringDiagnosticCode = "READY" | "FINAL_AUTHORITY_REQUIRED" | "IDENTITY_VERIFICATION_REQUIRED" |
  "EMPLOYMENT_ELIGIBILITY_REQUIRED" | "STAGES_INCOMPLETE" | "OFFER_REQUIRED" | "AGREEMENT_REQUIRED" |
  "SCREENING_UNRESOLVED" | "CONTRACT_REVIEW_REQUIRED" | "VACANCY_UNAVAILABLE" | "STALE_EVIDENCE" | "OTHER_REQUIREMENT" | "SYSTEM_FAILURE";

export class FinalHiringBlocked extends Error {
  constructor(message: string, public readonly diagnosticCode: FinalHiringDiagnosticCode = "OTHER_REQUIREMENT") {
    super(message);
    this.name = "FinalHiringBlocked";
  }
}

export async function lockFinalHiringCase(tx: Tx, scope: Case) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "JobApplication"
    WHERE id = ${scope.applicationId} AND "organizationId" = ${scope.organizationId} AND "deletedAt" IS NULL FOR UPDATE`;
  if (rows.length !== 1) throw new FinalHiringBlocked("Scoped hiring application is unavailable.");
}

export async function requirePrimaryFinalHiringAuthority(tx: Tx, actor: Actor) {
  if (!(await canAuthorizeFinalHiring(tx, actor))) {
    throw new FinalHiringBlocked("Final hiring requires the current primary administrator with MFA.");
  }
}

async function buildFinalHiringSnapshot(tx: Tx, scope: Case, alreadyConverted = false) {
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
  if (!alreadyConverted) {
    const vacancy = await tx.hrVacancy.findFirst({
      where: { id: application.vacancyId, organizationId: scope.organizationId },
      select: { id: true, numberOfOpenings: true, filledOpenings: true },
    });
    if (!vacancy) throw new FinalHiringBlocked("The scoped vacancy is unavailable.", "VACANCY_UNAVAILABLE");
    const historical = await tx.$queryRaw<{ converted: number }[]>`SELECT count(*)::int AS converted
      FROM "HrPreHireConversion" c JOIN "JobApplication" a
        ON a.id = c."applicationId" AND a."organizationId" = c."organizationId"
      WHERE c."organizationId" = ${scope.organizationId} AND a."vacancyId" = ${vacancy.id}`;
    if (Math.max(vacancy.filledOpenings, historical[0]?.converted ?? 0) >= vacancy.numberOfOpenings) {
      throw new FinalHiringBlocked("The vacancy has no remaining hiring capacity.", "VACANCY_UNAVAILABLE");
    }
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
  if (!handover || !offerApproval || !terms || !isContractualOffer(terms) || !acceptance || !offer ||
      offer.status !== "ACCEPTED" || offer.applicationId !== application.id || offer.organizationId !== scope.organizationId ||
      acceptance.applicantId !== application.applicantId || acceptance.offerVersionId !== terms.id) {
    throw new FinalHiringBlocked("Current exact approved and accepted offer terms are required.");
  }
  let agreement: Awaited<ReturnType<typeof requireApprovedAgreementRevision>>;
  try {
    agreement = await requireApprovedAgreementRevision(tx, { ...scope, offerVersionId: terms.id });
  } catch (error) {
    if (error instanceof AgreementRevisionBlocked) throw new FinalHiringBlocked(error.message, "AGREEMENT_REQUIRED");
    throw error;
  }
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

function finalHiringBlockCode(message: string): FinalHiringDiagnosticCode {
  const text = message.toLowerCase();
  if (text.includes("primary administrator") || text.includes("mfa")) return "FINAL_AUTHORITY_REQUIRED";
  if (text.includes("stage 2 identity") || text.includes("identity document")) return "IDENTITY_VERIFICATION_REQUIRED";
  if (text.includes("eligibility requirement") || text.includes("right to work")) return "EMPLOYMENT_ELIGIBILITY_REQUIRED";
  if (text.includes("stages 1 through 7") || text.includes("prior stage")) return "STAGES_INCOMPLETE";
  if (text.includes("offer")) return "OFFER_REQUIRED";
  if (text.includes("agreement")) return "AGREEMENT_REQUIRED";
  if (text.includes("screening") || text.includes("assessment")) return "SCREENING_UNRESOLVED";
  if (text.includes("contract review") || text.includes("amendment")) return "CONTRACT_REVIEW_REQUIRED";
  if (text.includes("vacancy") || text.includes("position")) return "VACANCY_UNAVAILABLE";
  if (text.includes("changed") || text.includes("stale") || text.includes("no longer current") || text.includes("expired")) return "STALE_EVIDENCE";
  return "OTHER_REQUIREMENT";
}

export type FinalHiringReadiness =
  | { status: "READY"; code: "READY"; message: string; snapshot: Awaited<ReturnType<typeof buildFinalHiringSnapshot>> }
  | { status: "BLOCKED" | "UNAUTHORIZED" | "STALE_OR_CHANGED" | "SYSTEM_FAILURE"; code: FinalHiringDiagnosticCode; message: string; cause?: unknown };

/** Shared fail-closed evaluator used by both the Stage 8 screen and server decision path. */
export async function evaluateFinalHiringReadiness(tx: Tx, scope: Case, actor?: Actor, alreadyConverted = false): Promise<FinalHiringReadiness> {
  if (actor) {
    try { await requirePrimaryFinalHiringAuthority(tx, actor); }
    catch (error) {
      if (error instanceof FinalHiringBlocked) return { status: "UNAUTHORIZED", code: "FINAL_AUTHORITY_REQUIRED", message: "Final hiring requires the designated primary administrator with MFA." };
      return { status: "SYSTEM_FAILURE", code: "SYSTEM_FAILURE", message: "Final hiring authority could not be checked because of a service error.", cause: error };
    }
  }
  try {
    const snapshot = await buildFinalHiringSnapshot(tx, scope, alreadyConverted);
    return { status: "READY", code: "READY", message: "All system-verified requirements are satisfied.", snapshot };
  } catch (error) {
    if (error instanceof FinalHiringBlocked) {
      const code = error.diagnosticCode === "OTHER_REQUIREMENT" ? finalHiringBlockCode(error.message) : error.diagnosticCode;
      return { status: code === "STALE_EVIDENCE" ? "STALE_OR_CHANGED" : "BLOCKED", code, message: error.message };
    }
    if (error instanceof ScreeningOutstandingError) {
      return { status: "BLOCKED", code: "SCREENING_UNRESOLVED", message: "Resolve outstanding interviews or assessments before final hiring." };
    }
    return { status: "SYSTEM_FAILURE", code: "SYSTEM_FAILURE", message: "Final hiring requirements could not be checked because of a service error.", cause: error };
  }
}

export async function finalHiringSnapshot(tx: Tx, scope: Case, alreadyConverted = false) {
  const readiness = await evaluateFinalHiringReadiness(tx, scope, undefined, alreadyConverted);
  if (readiness.status === "READY") return readiness.snapshot;
  if (readiness.status === "SYSTEM_FAILURE") throw readiness.cause;
  throw new FinalHiringBlocked(readiness.message, readiness.code);
}

export async function recordPrimaryHiringDecision(tx: Tx, actor: Actor, checklistSubmissionId: string,
  snapshot: Awaited<ReturnType<typeof finalHiringSnapshot>>) {
  await requirePrimaryFinalHiringAuthority(tx, actor);
  return tx.hrFinalHiringDecision.create({ data: {
    ...actor, kind: "PRIMARY", checklistSubmissionId,
    handoverId: snapshot.evidence.handoverId, offerVersionId: snapshot.evidence.offerVersionId,
    offerAcceptanceId: snapshot.evidence.offerAcceptanceId, evidence: snapshot.evidence, evidenceDigest: snapshot.evidenceDigest,
  } });
}

export async function assertFinalChecklist(tx: Tx, input: { stageId: string; submissionId: string }) {
  const submission = await tx.stageSubmission.findFirst({
    where: { id: input.submissionId, stageId: input.stageId, status: "Approved" },
  });
  const payload = submission?.payload as { checklistVersion?: unknown; confirmed?: Record<string, unknown> } | undefined;
  if (payload?.checklistVersion !== 2 || !stage8ChecklistKeys.every((key) => payload.confirmed?.[key] === true)) {
    throw new FinalHiringBlocked("A complete current final HR checklist is required.");
  }
}

export async function requireFinalizedRecruitmentConversionAuthority(tx: Tx, input: Case & { employeeId: string }) {
  const { organizationId, applicationId, employeeId } = input;
  const conversion = await tx.hrPreHireConversion.findFirst({
    where: { organizationId, applicationId, employeeId }, include: { finalHrApproval: true },
  });
  const hr = conversion?.finalHrApproval;
  if (!conversion || !hr?.checklistSubmissionId || hr.actorUserId !== conversion.convertedById ||
      hr.organizationId !== organizationId || hr.applicationId !== applicationId || hr.handoverId !== conversion.handoverId) {
    throw new FinalHiringBlocked("Conversion lacks an attributable final hiring decision.");
  }
  const snapshot = await finalHiringSnapshot(tx, { organizationId, applicationId }, true);
  const { evidence } = snapshot;
  if (hr.kind !== "PRIMARY" || snapshot.evidenceDigest !== hr.evidenceDigest ||
      hr.offerVersionId !== evidence.offerVersionId ||
      hr.offerAcceptanceId !== evidence.offerAcceptanceId) {
    throw new FinalHiringBlocked("The current hiring evidence requires reconciliation before employee access.");
  }
  await assertFinalChecklist(tx, { stageId: snapshot.stage8.id, submissionId: hr.checklistSubmissionId });
  return conversion;
}
