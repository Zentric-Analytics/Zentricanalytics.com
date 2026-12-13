import { isContractualOffer } from "./employment-start";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { stage8ChecklistKeys } from "@/lib/hiring";
import { appendHrAudit } from "../audit";
import { requireApprovedAgreementRevision } from "./agreement-revisions";
import { OfferAmendmentError, requireNoIssuedOfferAmendment } from "./offer-amendments";
import { requireCurrentScreeningResolution } from "./screening-progress";
import { HandoverEvidenceBlocked, requireCurrentHandoverVerification } from "./verification-evidence";

type Case = { organizationId: string; applicationId: string };
type Actor = Case & { actorUserId: string };
type Tx = Prisma.TransactionClient;

export class FinalHiringBlocked extends Error {}

async function lockedOwner(tx: Tx, organizationId: string, write = false) {
  if (write) {
    await tx.$queryRaw`SELECT "organizationId" FROM "HrFinalHiringOwner" WHERE "organizationId" = ${organizationId} FOR UPDATE`;
  } else {
    await tx.$queryRaw`SELECT "organizationId" FROM "HrFinalHiringOwner" WHERE "organizationId" = ${organizationId} FOR SHARE`;
  }
  const owner = await tx.hrFinalHiringOwner.findUnique({ where: { organizationId } });
  if (!owner) throw new FinalHiringBlocked("Company owner authority is unconfigured.");
  return owner;
}

export async function lockFinalHiringCase(tx: Tx, scope: Case) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "JobApplication"
    WHERE id = ${scope.applicationId} AND "organizationId" = ${scope.organizationId} AND "deletedAt" IS NULL FOR UPDATE`;
  if (rows.length !== 1) throw new FinalHiringBlocked("Scoped hiring application is unavailable.");
}

export async function companyHiringAuthority(tx: Tx, actor: Actor, { locked = false, ownerOnly = false } = {}) {
  const owner = locked
    ? await lockedOwner(tx, actor.organizationId, ownerOnly)
    : await tx.hrFinalHiringOwner.findUnique({ where: { organizationId: actor.organizationId } });
  if (!owner) throw new FinalHiringBlocked("Company owner authority is unconfigured.");
  if (locked) {
    await tx.$queryRaw`SELECT id FROM "HrUser" WHERE id = ${actor.actorUserId}
      AND "organizationId" = ${actor.organizationId} FOR SHARE`;
  }
  const user = await tx.hrUser.findFirst({
    where: { id: actor.actorUserId, organizationId: actor.organizationId, status: "ACTIVE", deletedAt: null, mfaEnabled: true,
      mfaSecretEncrypted: { not: null } },
    select: { id: true },
  });
  if (!user) throw new FinalHiringBlocked("Company hiring authority requires an active company account with MFA.");
  if (owner.userId === actor.actorUserId) return { owner, delegationId: null };
  if (ownerOnly) throw new FinalHiringBlocked("Only the company owner may manage final hiring delegates.");
  const grant = await tx.hrFinalHiringDelegate.findFirst({
    where: {
      organizationId: actor.organizationId, applicationId: actor.applicationId, userId: actor.actorUserId,
      appointedById: owner.userId, ownerRevision: owner.revision, revokedAt: null, expiresAt: { gt: new Date() },
    },
    orderBy: { appointedAt: "desc" },
  });
  if (!grant) throw new FinalHiringBlocked("Current company authority for this application is required.");
  return { owner, delegationId: grant.id };
}

export async function manageFinalHiringDelegate(tx: Tx, actor: Actor,
  operation: { delegateUserId: string; expiresAt: Date } | { revokeId: string }) {
  await lockFinalHiringCase(tx, actor);
  const { owner } = await companyHiringAuthority(tx, actor, { locked: true, ownerOnly: true });
  let grantId: string;
  if ("revokeId" in operation) {
    const updated = await tx.hrFinalHiringDelegate.updateMany({
      where: { id: operation.revokeId, organizationId: actor.organizationId, applicationId: actor.applicationId, revokedAt: null },
      data: { revokedAt: new Date(), revokedById: actor.actorUserId },
    });
    if (!updated.count) throw new FinalHiringBlocked("The delegation is unavailable or already revoked.");
    grantId = operation.revokeId;
  } else {
    const now = new Date();
    if (!(operation.expiresAt > now) || operation.delegateUserId === actor.actorUserId) {
      throw new FinalHiringBlocked("Select a different actor and a future grant expiry.");
    }
    const delegatedUser = await tx.hrUser.findFirst({
      where: { id: operation.delegateUserId, organizationId: actor.organizationId, status: "ACTIVE", deletedAt: null },
      select: { id: true },
    });
    if (!delegatedUser) throw new FinalHiringBlocked("The delegate is unavailable.");
    const existing = await tx.hrFinalHiringDelegate.findFirst({
      where: { organizationId: actor.organizationId, applicationId: actor.applicationId, userId: delegatedUser.id,
        ownerRevision: owner.revision, revokedAt: null, expiresAt: { gt: now } },
    });
    if (existing) throw new FinalHiringBlocked("Revoke the current grant before appointing another.");
    const grant = await tx.hrFinalHiringDelegate.create({ data: {
      organizationId: actor.organizationId, applicationId: actor.applicationId, userId: delegatedUser.id,
      appointedById: actor.actorUserId, ownerRevision: owner.revision, appointedAt: now, expiresAt: operation.expiresAt,
    } });
    grantId = grant.id;
  }
  await appendHrAudit(tx, {
    organizationId: actor.organizationId, actorUserId: actor.actorUserId,
    entityType: "HrFinalHiringDelegate", entityId: grantId,
    action: "revokeId" in operation ? "hr.recruitment.final_hiring.delegate_revoked" : "hr.recruitment.final_hiring.delegate_appointed",
    newValues: { applicationId: actor.applicationId, ownerRevision: owner.revision },
    reason: "Owner-managed application-specific final hiring delegation",
  });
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

export async function recordCompanyHiringApproval(tx: Tx, actor: Actor, expectedDigest: string) {
  await lockFinalHiringCase(tx, actor);
  const authority = await companyHiringAuthority(tx, actor, { locked: true });
  const snapshot = await finalHiringSnapshot(tx, actor);
  if (expectedDigest !== snapshot.evidenceDigest) throw new FinalHiringBlocked("Hiring evidence changed. Review the current revision.");
  const existing = await tx.hrFinalHiringDecision.findFirst({ where: {
    organizationId: actor.organizationId, applicationId: actor.applicationId, kind: "COMPANY", actorUserId: actor.actorUserId,
    ownerRevision: authority.owner.revision, delegationId: authority.delegationId, evidenceDigest: expectedDigest,
  } });
  if (existing) return existing;
  const decision = await tx.hrFinalHiringDecision.create({ data: {
    ...actor, kind: "COMPANY", ownerRevision: authority.owner.revision, delegationId: authority.delegationId,
    handoverId: snapshot.evidence.handoverId, offerVersionId: snapshot.evidence.offerVersionId,
    offerAcceptanceId: snapshot.evidence.offerAcceptanceId, evidence: snapshot.evidence, evidenceDigest: snapshot.evidenceDigest,
  } });
  await appendHrAudit(tx, {
    organizationId: actor.organizationId, actorUserId: actor.actorUserId,
    entityType: "HrFinalHiringDecision", entityId: decision.id, action: "hr.recruitment.final_hiring.company_approved",
    newValues: { applicationId: actor.applicationId, offerVersionId: decision.offerVersionId, evidenceDigest: decision.evidenceDigest },
    reason: "Company approval of the current accepted offer and eligibility evidence",
  });
  return decision;
}

export async function requireIndependentCompanyApproval(tx: Tx, reviewer: Actor) {
  const snapshot = await finalHiringSnapshot(tx, reviewer);
  const decisions = await tx.hrFinalHiringDecision.findMany({
    where: {
      organizationId: reviewer.organizationId, applicationId: reviewer.applicationId, kind: "COMPANY",
      evidenceDigest: snapshot.evidenceDigest, actorUserId: { not: reviewer.actorUserId },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  for (const company of decisions) {
    try {
      const authority = await companyHiringAuthority(tx, { ...reviewer, actorUserId: company.actorUserId }, { locked: true });
      if (company.ownerRevision === authority.owner.revision && company.delegationId === authority.delegationId) return { company, snapshot };
    } catch (error) {
      if (!(error instanceof FinalHiringBlocked)) throw error;
    }
  }
  throw new FinalHiringBlocked("Independent current company approval is required.");
}

export async function recordFinalHrDecision(tx: Tx, reviewer: Actor, checklistSubmissionId: string,
  { company, snapshot }: Awaited<ReturnType<typeof requireIndependentCompanyApproval>>) {
  return tx.hrFinalHiringDecision.create({ data: {
    ...reviewer, kind: "FINAL_HR", ownerRevision: company.ownerRevision, checklistSubmissionId,
    handoverId: snapshot.evidence.handoverId, offerVersionId: snapshot.evidence.offerVersionId,
    offerAcceptanceId: snapshot.evidence.offerAcceptanceId, evidence: snapshot.evidence, evidenceDigest: snapshot.evidenceDigest,
  } });
}

export async function assertFinalChecklist(tx: Tx, input: { stageId: string; submissionId: string }) {
  const submission = await tx.stageSubmission.findFirst({
    where: { id: input.submissionId, stageId: input.stageId, status: "Approved" },
  });
  const payload = submission?.payload as { checklistVersion?: unknown; confirmed?: Record<string, unknown> } | undefined;
  if (payload?.checklistVersion !== 1 || !stage8ChecklistKeys.every((key) => payload.confirmed?.[key] === true)) {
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
  if (!conversion || !company || company.kind !== "COMPANY" || !hr || hr.kind !== "FINAL_HR" ||
      !hr.checklistSubmissionId || company.actorUserId === hr.actorUserId || hr.actorUserId !== conversion.convertedById ||
      company.organizationId !== organizationId || hr.organizationId !== organizationId ||
      company.applicationId !== applicationId || hr.applicationId !== applicationId ||
      company.handoverId !== conversion.handoverId || hr.handoverId !== conversion.handoverId ||
      company.evidenceDigest !== hr.evidenceDigest || company.offerVersionId !== hr.offerVersionId ||
      company.offerAcceptanceId !== hr.offerAcceptanceId) {
    throw new FinalHiringBlocked("Conversion lacks attributable independent final hiring decisions.");
  }
  const snapshot = await finalHiringSnapshot(tx, { organizationId, applicationId }, true);
  if (snapshot.evidenceDigest !== hr.evidenceDigest) {
    throw new FinalHiringBlocked("The current eligibility evidence requires review before activation.");
  }
  await assertFinalChecklist(tx, { stageId: snapshot.stage8.id, submissionId: hr.checklistSubmissionId });
  return conversion;
}
