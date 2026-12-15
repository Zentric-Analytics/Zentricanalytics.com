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
  | { status: "READY"; code: "READY"; message: string; requirements: FinalHiringRequirement[]; snapshot: Awaited<ReturnType<typeof buildFinalHiringSnapshot>> }
  | { status: "BLOCKED" | "UNAUTHORIZED" | "STALE_OR_CHANGED" | "SYSTEM_FAILURE"; code: FinalHiringDiagnosticCode; message: string; requirements: FinalHiringRequirement[]; cause?: unknown };

export type FinalHiringRequirement = {
  key: string;
  name: string;
  status: "SATISFIED" | "BLOCKED" | "NOT_EVALUATED";
  reason: string;
  workflow: string;
  resolutionPath?: string;
  dependsOn?: string[];
};

function requirement(key: string, name: string, workflow: string, resolutionPath?: string, dependsOn?: string[]): FinalHiringRequirement {
  return { key, name, status: "SATISFIED", reason: "Verified by the final hiring readiness evaluator.", workflow, ...(resolutionPath ? { resolutionPath } : {}), ...(dependsOn?.length ? { dependsOn } : {}) };
}

/** Collects independent decision gates for explanation. The final snapshot builder below remains the authority for approval. */
async function collectFinalHiringRequirements(tx: Tx, scope: Case, actor: Actor | undefined, alreadyConverted: boolean) {
  const requirements: FinalHiringRequirement[] = [];
  const add = (item: Omit<FinalHiringRequirement, "status">) => requirements.push({ ...item, status: "BLOCKED" });
  const app = await tx.jobApplication.findFirst({
    where: { id: scope.applicationId, organizationId: scope.organizationId, deletedAt: null },
    include: { stages: { orderBy: { stageOrder: "asc" }, include: {
      submissions: { orderBy: { version: "desc" }, take: 1 },
      approvals: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1 },
    } } },
  });

  if (!app) {
    add({ key: "application", name: "Recruitment case", reason: "The scoped application is unavailable or deleted.", workflow: "Recruitment case", resolutionPath: `/hr/recruitment/${scope.applicationId}` });
    return requirements;
  }

  const stage8 = app.stages.find(stage => stage.stageOrder === 8);
  const caseReady = Boolean(app.vacancyId && stage8 && app.currentStageOrder === 8 &&
    (alreadyConverted ? app.status === "Hired" && stage8.status === "Approved" : app.status === "Final Review" && ["Available", "Correction Requested"].includes(stage8.status)));
  requirements.push({ ...requirement("application", "Current final-review case", "Recruitment Stage 8", `/hr/recruitment/${app.id}#stage-8`), status: caseReady ? "SATISFIED" : "BLOCKED", reason: caseReady ? "The application and Stage 8 are in a valid final decision state." : "The application, current stage, vacancy, or Stage 8 status is not eligible for this final decision." });

  for (let order = 1; order <= 7; order++) {
    const stage = app.stages.find(item => item.stageOrder === order);
    const submission = stage?.submissions[0];
    const approval = stage?.approvals[0];
    const complete = Boolean(stage && (stage.status === "Approved" || stage.status === "Completed") &&
      (order === 4 || (approval?.action === "Approved" && (!submission || approval.reviewedSubmissionId === submission.id))));
    requirements.push({ ...requirement(`stage-${order}`, `Stage ${order} completion and current decision`, `Recruitment Stage ${order}`, `/hr/recruitment/${app.id}#stage-${order}`), status: complete ? "SATISFIED" : "BLOCKED", reason: complete ? "The stage is complete and its current submission has the required decision." : `Stage ${order} is missing, incomplete, or its latest approval does not match the current submission.` });
  }

  const authority = actor ? await canAuthorizeFinalHiring(tx, actor).catch(() => false) : true;
  requirements.push({ ...requirement("final-authority", "Primary administrator authority and MFA", "HR security and authority", "/hr/security"), status: authority ? "SATISFIED" : "BLOCKED", reason: authority ? "The current primary administrator authority and MFA check passed." : "Final hiring requires the current designated primary administrator with MFA." });

  const hold = await tx.hrRecruitmentException.findFirst({ where: { organizationId: scope.organizationId, applicationId: scope.applicationId, kind: "CONTRACT_WITHDRAWAL_REVIEW", status: "HELD_FOR_CONTRACT_REVIEW" }, select: { id: true } });
  requirements.push({ ...requirement("contract-hold", "Contract review holds", "Contract exceptions", `/hr/recruitment/${app.id}/exceptions`), status: hold ? "BLOCKED" : "SATISFIED", reason: hold ? "A contract withdrawal is held for formal review." : "No active contract withdrawal review hold was found." });

  let amendmentIssue: string | null = null;
  try { await requireNoIssuedOfferAmendment(tx, scope); }
  catch (error) { if (error instanceof OfferAmendmentError) amendmentIssue = error.message; else throw error; }
  requirements.push({ ...requirement("offer-amendment", "Issued offer amendments", "Versioned offer workspace", `/hr/recruitment/${app.id}/tools#offers`), status: amendmentIssue ? "BLOCKED" : "SATISFIED", reason: amendmentIssue ?? "No unresolved issued amendment blocks the current accepted terms." });

  const handover = await tx.hrRecruitmentHandover.findFirst({
    where: { organizationId: scope.organizationId, applicationId: scope.applicationId,
      status: { in: alreadyConverted ? ["CONVERTED_TO_PRE_HIRE"] : ["IN_REVIEW", "APPROVED", "PENDING_HR_REVIEW"] } },
    include: { offerAcceptance: { include: { offer: { include: { acceptedVersion: true, approvals: true } } } } },
  });
  const acceptance = handover?.offerAcceptance;
  const offer = acceptance?.offer;
  const terms = offer?.acceptedVersion;
  const offerApproval = offer?.approvals.find(row => row.offerVersionId === terms?.id && row.decision === "APPROVED");
  const offerReady = Boolean(handover && acceptance && offer && terms && isContractualOffer(terms) && offerApproval &&
    offer.status === "ACCEPTED" && offer.applicationId === app.id && offer.organizationId === scope.organizationId &&
    acceptance.applicantId === app.applicantId && acceptance.offerVersionId === terms.id);
  requirements.push({ ...requirement("accepted-offer", "Exact approved and accepted offer", "Versioned offer workspace", `/hr/recruitment/${app.id}/tools#offers`), status: offerReady ? "SATISFIED" : "BLOCKED", reason: offerReady ? "The current exact offer version is approved, contractual, and accepted by this applicant." : "A current exact offer version with matching approval, contractual terms, and applicant acceptance is required." });

  if (offerReady && terms) {
    try {
      await requireApprovedAgreementRevision(tx, { ...scope, offerVersionId: terms.id });
      requirements.push(requirement("signed-agreement", "Signed agreement revision and approval", "Recruitment Stage 5", `/hr/recruitment/${app.id}#stage-5`));
    } catch (error) {
      if (error instanceof AgreementRevisionBlocked) add({ key: "signed-agreement", name: "Signed agreement revision and approval", reason: error.message, workflow: "Recruitment Stage 5", resolutionPath: `/hr/recruitment/${app.id}#stage-5`, dependsOn: ["accepted-offer"] });
      else throw error;
    }
  } else {
    add({ key: "signed-agreement", name: "Signed agreement revision and approval", reason: "The agreement cannot be checked against the exact accepted offer until that offer is valid.", workflow: "Recruitment Stage 5", resolutionPath: `/hr/recruitment/${app.id}#stage-5`, dependsOn: ["accepted-offer"] });
  }

  if (app.vacancyId && !alreadyConverted) {
    const vacancy = await tx.hrVacancy.findFirst({ where: { id: app.vacancyId, organizationId: scope.organizationId }, select: { id: true, numberOfOpenings: true, filledOpenings: true } });
    if (!vacancy) add({ key: "vacancy-capacity", name: "Vacancy and remaining hiring capacity", reason: "The application’s scoped vacancy is unavailable.", workflow: "Vacancy management", resolutionPath: "/hr/admin/vacancies" });
    else {
      const historical = await tx.$queryRaw<{ converted: number }[]>`SELECT count(*)::int AS converted FROM "HrPreHireConversion" c JOIN "JobApplication" a ON a.id = c."applicationId" AND a."organizationId" = c."organizationId" WHERE c."organizationId" = ${scope.organizationId} AND a."vacancyId" = ${vacancy.id}`;
      const capacity = Math.max(vacancy.filledOpenings, historical[0]?.converted ?? 0) < vacancy.numberOfOpenings;
      requirements.push({ ...requirement("vacancy-capacity", "Vacancy and remaining hiring capacity", "Vacancy management", "/hr/admin/vacancies"), status: capacity ? "SATISFIED" : "BLOCKED", reason: capacity ? "A vacancy opening remains available." : "The vacancy has no remaining hiring capacity." });
    }
  } else if (!alreadyConverted) {
    add({ key: "vacancy-capacity", name: "Vacancy and remaining hiring capacity", reason: "The application has no linked vacancy, so hiring capacity cannot be verified.", workflow: "Vacancy management", resolutionPath: "/hr/admin/vacancies", dependsOn: ["application"] });
  } else requirements.push(requirement("vacancy-capacity", "Vacancy capacity", "Completed conversion"));

  if (handover) {
    const requirementRows = await tx.hrRecruitmentRequirement.findMany({ where: { handoverId: handover.id } });
    const identityDefinitions = await tx.hrRecruitmentRequirementDefinition.findMany({ where: { organizationId: scope.organizationId, key: { in: ["IDENTITY", "RIGHT_TO_WORK"] } }, select: { id: true, key: true } });
    for (const key of ["IDENTITY", "RIGHT_TO_WORK"] as const) {
      const definition = identityDefinitions.find(item => item.key === key);
      const row = requirementRows.find(item => item.definitionId === definition?.id);
      const current = Boolean(row && row.status === "VERIFIED" && (!row.expiresAt || row.expiresAt > new Date()));
      requirements.push({ ...requirement(key.toLowerCase(), key === "IDENTITY" ? "Current Stage 2 identity verification" : "Employment eligibility (RIGHT_TO_WORK)", "HR handover evidence review", `/hr/admin/handovers/${handover.id}`), status: current ? "SATISFIED" : "BLOCKED", reason: current ? "A current verification decision is recorded; final validation also checks the exact current evidence." : key === "IDENTITY" ? "Current Stage 2 identity evidence must be formally verified and carried into the handover." : "A separate current employment-eligibility decision is required; identity verification does not satisfy it." });
    }
    try {
      await requireCurrentHandoverVerification(tx, { organizationId: scope.organizationId, handoverId: handover.id });
      requirements.push(requirement("handover-evidence", "Current reviewed documents and evidence lineage", "HR handover evidence review", `/hr/admin/handovers/${handover.id}`));
    } catch (error) {
      if (error instanceof HandoverEvidenceBlocked) add({ key: "handover-evidence", name: "Current reviewed documents and evidence lineage", reason: error.message, workflow: "HR handover evidence review", resolutionPath: `/hr/admin/handovers/${handover.id}`, dependsOn: ["identity", "right_to_work"] });
      else throw error;
    }
  } else {
    add({ key: "handover-evidence", name: "HR handover and current evidence", reason: "A valid HR handover is required before final hiring evidence can be checked.", workflow: "HR handover", resolutionPath: `/hr/recruitment/${app.id}`, dependsOn: ["accepted-offer"] });
  }

  try {
    await requireCurrentScreeningResolution(tx, scope);
    requirements.push(requirement("screening", "Interview and assessment resolution", "Recruitment tools", `/hr/recruitment/${app.id}/tools#screening`));
  } catch (error) {
    if (error instanceof ScreeningOutstandingError) add({ key: "screening", name: "Interview and assessment resolution", reason: error.message, workflow: "Recruitment tools", resolutionPath: `/hr/recruitment/${app.id}/tools#screening` });
    else throw error;
  }

  return requirements;
}

/** Shared fail-closed evaluator used by both the Stage 8 screen and server decision path. */
export async function evaluateFinalHiringReadiness(tx: Tx, scope: Case, actor?: Actor, alreadyConverted = false): Promise<FinalHiringReadiness> {
  let requirements: FinalHiringRequirement[] = [];
  if (actor) {
    try { await requirePrimaryFinalHiringAuthority(tx, actor); }
    catch (error) { if (error instanceof FinalHiringBlocked) return { status: "UNAUTHORIZED", code: "FINAL_AUTHORITY_REQUIRED", message: "Final hiring requires the designated primary administrator with MFA.", requirements: [ { key: "final-authority", name: "Primary administrator authority and MFA", status: "BLOCKED", reason: "Final hiring is restricted to the current designated primary administrator with MFA.", workflow: "HR security and authority", resolutionPath: "/hr/security" } ] }; return { status: "SYSTEM_FAILURE", code: "SYSTEM_FAILURE", message: "Final hiring authority could not be checked because of a service error.", requirements: [{ key: "authority-check", name: "Primary administrator authority and MFA", status: "NOT_EVALUATED", reason: "The authority check failed because of a service error.", workflow: "HR security and authority", resolutionPath: "/hr/security" }], cause: error }; }
  }
  try {
    requirements = await collectFinalHiringRequirements(tx, scope, actor, alreadyConverted);
    const blockers = requirements.filter(item => item.status === "BLOCKED");
    if (blockers.length) return { status: "BLOCKED", code: blockers[0].key === "final-authority" ? "FINAL_AUTHORITY_REQUIRED" : finalHiringBlockCode(blockers[0].reason), message: `${blockers.length} final hiring requirement${blockers.length === 1 ? " remains" : "s remain"} outstanding. Review the list below.`, requirements };
    const snapshot = await buildFinalHiringSnapshot(tx, scope, alreadyConverted);
    return { status: "READY", code: "READY", message: "All system-verified requirements are satisfied.", requirements, snapshot };
  } catch (error) {
    if (error instanceof FinalHiringBlocked) {
      const code = error.diagnosticCode === "OTHER_REQUIREMENT" ? finalHiringBlockCode(error.message) : error.diagnosticCode;
      return { status: code === "STALE_EVIDENCE" ? "STALE_OR_CHANGED" : "BLOCKED", code, message: error.message, requirements };
    }
    if (error instanceof ScreeningOutstandingError) {
      return { status: "BLOCKED", code: "SCREENING_UNRESOLVED", message: "Resolve outstanding interviews or assessments before final hiring.", requirements };
    }
    return { status: "SYSTEM_FAILURE", code: "SYSTEM_FAILURE", message: "Some final hiring requirements could not be evaluated because of a service error. Finalization remains unavailable.", requirements: [...requirements, { key: "system-evaluation", name: "Remaining system readiness checks", status: "NOT_EVALUATED", reason: "A service error interrupted the readiness evaluation. No final approval is permitted until the check succeeds.", workflow: "Service health", resolutionPath: `/hr/recruitment/${scope.applicationId}` }], cause: error };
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
