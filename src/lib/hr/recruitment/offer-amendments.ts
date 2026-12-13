import { Prisma } from "@prisma/client";
import { z } from "zod";
import { appendHrAudit } from "../audit";
import { enqueueHrEmail } from "../notifications/outbox";
import { assertVacancyCreatorOrDelegate } from "./delegation";
import { employmentStartInput, hasGovernedEmploymentStart, isContractualOffer, requireCurrentOfferStartPolicy, resolveContractualEmploymentStart, resolveEmploymentStart } from "./employment-start";
import { lockApplicationForOfferDecision, requireCurrentOfferPermission } from "./offers";
import { assertRecruitmentStageAccess } from "./stage-access";

const changeInput = z.discriminatedUnion("category", [
  z.object({ category: z.literal("START"), start: employmentStartInput }),
  z.object({ category: z.literal("COMPENSATION"), salary: z.coerce.number().positive(), currency: z.string().trim().regex(/^[A-Za-z]{3}$/).toUpperCase() }),
  z.object({ category: z.literal("WORK_MODE"), workMode: z.enum(["ONSITE", "HYBRID", "REMOTE"]) }),
  z.object({ category: z.literal("OTHER_TERMS"), text: z.string().trim().min(3).max(5000) }),
]);

type Tx = Prisma.TransactionClient;
type Scope = { organizationId: string; applicationId: string };
type Staff = Scope & { actorUserId: string };
type AmendmentOperation = "SUBMIT" | "APPROVE" | "REJECT" | "ISSUE";
const pending = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "ISSUED"];
const json = (value: Prisma.JsonValue): Prisma.InputJsonValue | typeof Prisma.JsonNull => value === null ? Prisma.JsonNull : value;

export class OfferAmendmentError extends Error {}

export async function requireNoIssuedOfferAmendment(tx: Tx, scope: Scope, now = new Date()) {
  const issued = await tx.hrRecruitmentOfferAmendment.findMany({
    where: { organizationId: scope.organizationId, applicationId: scope.applicationId, status: "ISSUED" },
    select: { proposedOfferVersionId: true, policyId: true, category: true },
  });
  for (const amendment of issued) {
    const proposal = await tx.hrRecruitmentOfferVersion.findUnique({ where: { id: amendment.proposedOfferVersionId } });
    if (proposal && proposal.expiresAt > now) {
      try {
        await amendmentPolicy(tx, scope.organizationId, amendment.category, now, amendment.policyId);
      } catch (error) {
        if (error instanceof OfferAmendmentError) continue;
        throw error;
      }
      throw new OfferAmendmentError("The issued employment-offer amendment needs the applicant's decision before conversion.");
    }
  }
}

async function amendmentPolicy(tx: Tx, organizationId: string, category: string, now: Date, policyId?: string) {
  await tx.$queryRaw`SELECT "organizationId" FROM "HrFinalHiringOwner" WHERE "organizationId" = ${organizationId} FOR SHARE`;
  const owner = await tx.hrFinalHiringOwner.findUnique({ where: { organizationId } });
  if (!owner) throw new OfferAmendmentError("The company-owner authorization for this amendment is unconfigured.");
  const matches = await tx.hrRecruitmentOfferAmendmentPolicy.findMany({ where: {
    id: policyId, organizationId, category, ownerUserId: owner.userId, ownerRevision: owner.revision,
    effectiveFrom: { lte: now }, expiresAt: { gt: now }, revokedAt: null, approvalReference: { not: "" },
  }, take: 2 });
  if (matches.length !== 1) throw new OfferAmendmentError("This amendment category requires a current, unambiguous owner-approved policy.");
  const policy = matches[0];
  await tx.$queryRaw`SELECT id FROM "HrRecruitmentOfferAmendmentPolicy" WHERE id = ${policy.id} FOR SHARE`;
  const current = await tx.hrRecruitmentOfferAmendmentPolicy.findFirst({ where: {
    id: policy.id, organizationId, ownerUserId: owner.userId, ownerRevision: owner.revision,
    effectiveFrom: { lte: now }, expiresAt: { gt: now }, revokedAt: null,
  } });
  if (!current) throw new OfferAmendmentError("Amendment authority changed. Reload before continuing.");
  return current;
}

async function amendmentCase(tx: Tx, scope: Scope) {
  const application = await lockApplicationForOfferDecision(tx, scope.organizationId, scope.applicationId);
  if (!application.vacancyId || application.currentStageOrder < 5 || application.status === "Hired" ||
      !["Agreement Pending", "Onboarding Pending", "Policy Pending", "Final Review"].includes(application.status)) {
    throw new OfferAmendmentError("This application does not permit a pre-conversion contractual amendment.");
  }
  if (await tx.hrRecruitmentException.findFirst({ where: {
    organizationId: scope.organizationId, applicationId: scope.applicationId,
    kind: "CONTRACT_WITHDRAWAL_REVIEW", status: "HELD_FOR_CONTRACT_REVIEW",
  }, select: { id: true } })) throw new OfferAmendmentError("This amendment is held while the existing contract withdrawal request is reviewed.");
  const [employee, priorConversion, offer] = await Promise.all([
    tx.hrEmployee.findUnique({ where: { recruitmentApplicationId: application.id }, select: { id: true } }),
    tx.hrPreHireConversion.findUnique({ where: { applicationId: application.id }, select: { id: true } }),
    tx.hrRecruitmentOffer.findFirstOrThrow({ where: {
      applicationId: application.id, organizationId: scope.organizationId, status: "ACCEPTED",
    }, include: { acceptedVersion: true } }),
  ]);
  const base = offer.acceptedVersion;
  if (employee || priorConversion || !base) {
    throw new OfferAmendmentError("Changes after employee conversion require a separate employment amendment policy.");
  }
  const acceptance = await tx.hrRecruitmentOfferAcceptance.findUnique({ where: { offerVersionId: base.id } });
  if (!acceptance || acceptance.offerId !== offer.id || acceptance.applicantId !== application.applicantId ||
      (!isContractualOffer(base) && (!base.legalEntityId || !hasGovernedEmploymentStart(base))) || !await tx.hrRecruitmentOfferApproval.findFirst({ where: {
        offerId: offer.id, offerVersionId: base.id, decision: "APPROVED",
      } })) throw new OfferAmendmentError("Reconcile the current accepted offer evidence before proposing an amendment.");
  return { application, vacancyId: application.vacancyId, offer, base, acceptance };
}

async function draftChanges(tx: Tx, scope: Scope, base: Awaited<ReturnType<typeof amendmentCase>>["base"], raw: z.infer<typeof changeInput>, now: Date) {
  switch (raw.category) {
    case "START": {
      const change = isContractualOffer(base)
        ? resolveContractualEmploymentStart(raw.start, base.startTimezone!)
        : await resolveEmploymentStart(tx, { organizationId: scope.organizationId, worksiteId: base.startWorksiteId!, legalEntityId: base.legalEntityId! }, raw.start, now);
      if (base.startKind === change.startKind && base.startLocalDate === change.startLocalDate &&
          base.startLocalTime === change.startLocalTime && base.startDate?.getTime() === change.startDate?.getTime()) break;
      return change;
    }
    case "COMPENSATION": {
      const salary = new Prisma.Decimal(raw.salary);
      if (salary.equals(base.salary) && raw.currency === base.currency) break;
      return { salary, currency: raw.currency };
    }
    case "WORK_MODE":
      if (raw.workMode !== base.workMode) return { workMode: raw.workMode };
      break;
    case "OTHER_TERMS": {
      const previous = typeof base.terms === "object" && base.terms && !Array.isArray(base.terms) ? base.terms : {};
      if (previous.text !== raw.text) return { terms: { ...previous, text: raw.text } };
    }
  }
  throw new OfferAmendmentError("The proposed terms match the current accepted terms.");
}

async function expireElapsedAmendments(tx: Tx, offerId: string, now: Date) {
  const open = await tx.hrRecruitmentOfferAmendment.findMany({ where: { offerId, status: { in: pending } } });
  for (const amendment of open) {
    const proposal = await tx.hrRecruitmentOfferVersion.findUnique({ where: { id: amendment.proposedOfferVersionId } });
    if (proposal && proposal.expiresAt <= now) {
      await tx.hrRecruitmentOfferAmendment.update({ where: { id: amendment.id }, data: { status: "EXPIRED", decisionAt: now, version: { increment: 1 } } });
      await appendHrAudit(tx, { organizationId: amendment.organizationId, entityType: "HrRecruitmentOfferAmendment",
        entityId: amendment.id, action: "hr.recruitment.offer_amendment.expired", newValues: { proposedOfferVersionId: proposal.id } });
    }
  }
}

export async function draftOfferAmendment(tx: Tx, input: Staff & {
  baseOfferVersionId: string; change: unknown; candidateSummary: string; internalReason: string; expiresAt: Date;
}, now = new Date()) {
  const change = changeInput.parse(input.change);
  const scope = await amendmentCase(tx, input);
  await requireCurrentOfferPermission(tx, input, "offer.create");
  await assertRecruitmentStageAccess(tx, { ...input, stage: 3 });
  const policy = await amendmentPolicy(tx, input.organizationId, change.category, now);
  if (input.actorUserId !== (policy.permittedAuthorId ?? policy.ownerUserId)) throw new OfferAmendmentError("This reviewer cannot draft this category of amendment.");
  if (scope.base.id !== input.baseOfferVersionId) throw new OfferAmendmentError("Accepted offer terms changed. Review the current version first.");
  const internalReason = z.string().trim().min(3).max(1000).parse(input.internalReason);
  const candidateSummary = z.string().trim().min(3).max(1000).parse(input.candidateSummary);
  if (!(input.expiresAt > now) || input.expiresAt > policy.expiresAt) throw new OfferAmendmentError("Choose a future deadline inside the approved policy period.");
  await expireElapsedAmendments(tx, scope.offer.id, now);
  if (await tx.hrRecruitmentOfferAmendment.count({ where: { offerId: scope.offer.id, status: { in: pending } } })) {
    throw new OfferAmendmentError("Resolve the current amendment before proposing another.");
  }
  const updates = await draftChanges(tx, input, scope.base, change, now);
  const latest = await tx.hrRecruitmentOfferVersion.aggregate({ where: { offerId: scope.offer.id }, _max: { version: true } });
  const { id: _id, version: _version, createdAt: _createdAt, createdById: _creator, allowances, benefits, terms, ...fields } = scope.base;
  const proposal = await tx.hrRecruitmentOfferVersion.create({ data: {
    ...fields, allowances: json(allowances), benefits: json(benefits), terms: json(terms), ...updates,
    version: (latest._max.version ?? 0) + 1, createdById: input.actorUserId, expiresAt: input.expiresAt,
  } });
  const amendment = await tx.hrRecruitmentOfferAmendment.create({ data: {
    organizationId: input.organizationId, applicationId: input.applicationId, offerId: scope.offer.id,
    baseOfferVersionId: scope.base.id, proposedOfferVersionId: proposal.id, policyId: policy.id,
    category: change.category, draftedById: input.actorUserId, internalReason, candidateSummary,
  } });
  await appendHrAudit(tx, { organizationId: input.organizationId, actorUserId: input.actorUserId, entityType: "HrRecruitmentOfferAmendment",
    entityId: amendment.id, action: "hr.recruitment.offer_amendment.drafted",
    newValues: { baseOfferVersionId: scope.base.id, proposedOfferVersionId: proposal.id, policyId: policy.id } });
  return amendment;
}

export async function changeOfferAmendment(tx: Tx, input: Staff & {
  amendmentId: string; expectedVersion: number; operation: AmendmentOperation;
}, now = new Date()) {
  const scope = await amendmentCase(tx, input);
  const amendment = await tx.hrRecruitmentOfferAmendment.findFirstOrThrow({ where: {
    id: input.amendmentId, organizationId: input.organizationId, applicationId: input.applicationId,
    offerId: scope.offer.id, baseOfferVersionId: scope.base.id, version: input.expectedVersion,
  } });
  const proposed = await tx.hrRecruitmentOfferVersion.findFirstOrThrow({ where: { id: amendment.proposedOfferVersionId, offerId: scope.offer.id } });
  if (proposed.expiresAt <= now) throw new OfferAmendmentError("This amendment expired. The previous accepted offer still applies.");
  const policy = await amendmentPolicy(tx, input.organizationId, amendment.category, now, amendment.policyId);
  const operation = input.operation;
  const transitions = {
    SUBMIT: { before: "DRAFT", after: "PENDING_APPROVAL", permission: "offer.submit" },
    APPROVE: { before: "PENDING_APPROVAL", after: "APPROVED", permission: "offer.approve" },
    REJECT: { before: "PENDING_APPROVAL", after: "REJECTED", permission: "offer.approve" },
    ISSUE: { before: "APPROVED", after: "ISSUED", permission: "offer.issue" },
  } as const;
  const { before, after, permission } = transitions[operation];
  if (amendment.status !== before) throw new OfferAmendmentError("This amendment changed. Review the current version.");
  await requireCurrentOfferPermission(tx, input, permission);
  const author = policy.permittedAuthorId ?? policy.ownerUserId;
  const reviewer = policy.permittedReviewerId ?? policy.ownerUserId;
  if (operation === "APPROVE" || operation === "REJECT") {
    if (input.actorUserId !== reviewer || input.actorUserId === amendment.draftedById) {
      throw new OfferAmendmentError("The amendment needs its independent, authorized reviewer.");
    }
    await assertVacancyCreatorOrDelegate(tx, { ...input, vacancyId: scope.vacancyId });
  } else {
    if (input.actorUserId !== author || input.actorUserId !== amendment.draftedById) throw new OfferAmendmentError("The assigned amendment author must perform this action.");
    await assertRecruitmentStageAccess(tx, { ...input, stage: 3 });
  }
  if (operation === "ISSUE") {
    if (amendment.approvedById !== reviewer || !amendment.approvedAt) throw new OfferAmendmentError("Current independent approval is required before issue.");
    if (!isContractualOffer(proposed)) await requireCurrentOfferStartPolicy(tx, input.organizationId, proposed, now);
  }
  const updated = await tx.hrRecruitmentOfferAmendment.updateMany({
    where: { id: amendment.id, version: input.expectedVersion, status: before, organizationId: input.organizationId },
    data: {
      status: after, version: { increment: 1 },
      ...(operation === "APPROVE" ? { approvedById: input.actorUserId, approvedAt: now } : {}),
      ...(operation === "REJECT" ? { decisionAt: now } : {}),
      ...(operation === "ISSUE" ? { issuedAt: now } : {}),
    },
  });
  if (updated.count !== 1) throw new OfferAmendmentError("This amendment changed. Review the current version.");
  if (operation === "APPROVE" || operation === "REJECT") await tx.hrRecruitmentOfferApproval.create({ data: {
    offerId: scope.offer.id, offerVersionId: proposed.id, step: 1, approverId: input.actorUserId,
    decision: operation === "APPROVE" ? "APPROVED" : "REJECTED",
  } });
  if (operation === "ISSUE") {
    const applicant = await tx.applicant.findUniqueOrThrow({ where: { id: scope.application.applicantId } });
    await tx.hrRecruitmentOfferDelivery.create({ data: {
      offerId: scope.offer.id, offerVersionId: proposed.id, channel: "EMAIL", idempotencyKey: `offer-delivery:${scope.offer.id}:${proposed.id}`, createdAt: now,
    } });
    await enqueueHrEmail(tx, { organizationId: input.organizationId, recipient: applicant.email,
      template: "hr-offer-amendment-issued", subject: "Review your proposed employment offer amendment",
      payload: { href: "/track", amendmentId: amendment.id }, idempotencyKey: `offer-amendment-issued:${amendment.id}` });
  }
  await appendHrAudit(tx, { organizationId: input.organizationId, actorUserId: input.actorUserId, entityType: "HrRecruitmentOfferAmendment",
    entityId: amendment.id, action: `hr.recruitment.offer_amendment.${after.toLowerCase()}`,
    previousValues: { status: before }, newValues: { status: after, proposedOfferVersionId: proposed.id } });
}

export async function decideOfferAmendment(tx: Tx, input: Scope & {
  applicantId: string; amendmentId: string; proposedOfferVersionId: string; expectedVersion: number;
  decision: "ACCEPT" | "DECLINE"; candidateDecisionNote?: string;
}, now = new Date()) {
  const scope = await amendmentCase(tx, input);
  if (scope.application.applicantId !== input.applicantId) throw new OfferAmendmentError("This offer is unavailable.");
  const amendment = await tx.hrRecruitmentOfferAmendment.findFirstOrThrow({
    where: { id: input.amendmentId, organizationId: input.organizationId, applicationId: input.applicationId,
      offerId: scope.offer.id, proposedOfferVersionId: input.proposedOfferVersionId },
  });
  if (input.decision === "ACCEPT" && amendment.status === "ACCEPTED" &&
      amendment.proposedOfferVersionId === scope.base.id && amendment.acceptedResponseId === scope.acceptance.id) return "ACCEPTED";
  if (input.decision === "DECLINE" && amendment.status === "DECLINED") return "DECLINED";
  if (amendment.status !== "ISSUED" || amendment.version !== input.expectedVersion || amendment.baseOfferVersionId !== scope.base.id) {
    throw new OfferAmendmentError("This amendment changed. The current accepted terms still apply.");
  }
  const proposal = await tx.hrRecruitmentOfferVersion.findFirstOrThrow({ where: { id: amendment.proposedOfferVersionId, offerId: scope.offer.id } });
  if (proposal.expiresAt <= now) throw new OfferAmendmentError("This amendment expired. The current accepted terms still apply.");
  const candidateDecisionNote = z.string().trim().max(1000).optional().parse(input.candidateDecisionNote) || null;
  let acceptedResponseId: string | undefined;
  if (input.decision === "ACCEPT") {
    const policy = await amendmentPolicy(tx, input.organizationId, amendment.category, now, amendment.policyId);
    const approver = amendment.approvedById;
    if (!approver || approver === amendment.draftedById || approver !== (policy.permittedReviewerId ?? policy.ownerUserId) ||
        !amendment.approvedAt || !await tx.hrRecruitmentOfferApproval.findFirst({ where: {
          offerId: scope.offer.id, offerVersionId: proposal.id, approverId: approver, decision: "APPROVED",
        } })) throw new OfferAmendmentError("The amendment no longer has an authorized independent approval.");
    await requireCurrentOfferPermission(tx, { organizationId: input.organizationId, actorUserId: approver }, "offer.approve");
    await assertVacancyCreatorOrDelegate(tx, { ...input, actorUserId: approver, vacancyId: scope.vacancyId });
    const startDate = isContractualOffer(proposal) ? proposal.startDate
      : await requireCurrentOfferStartPolicy(tx, input.organizationId, proposal, now);
    const response = await tx.hrRecruitmentOfferAcceptance.create({ data: {
      offerId: scope.offer.id, offerVersionId: proposal.id, applicantId: input.applicantId, method: "SECURE_CANDIDATE_AMENDMENT",
      acceptedAt: now, evidence: { amendmentId: amendment.id, replacedAcceptanceId: scope.acceptance.id, candidateDecisionNote },
    } });
    acceptedResponseId = response.id;
    const portfolio = await tx.hrRecruitmentOffer.updateMany({
      where: { id: scope.offer.id, organizationId: input.organizationId, acceptedVersionId: scope.base.id, version: scope.offer.version },
      data: { acceptedVersionId: proposal.id, activeVersionId: proposal.id, version: { increment: 1 } },
    });
    if (portfolio.count !== 1) throw new OfferAmendmentError("The accepted offer changed. Reload before continuing.");
    const handovers = await tx.hrRecruitmentHandover.findMany({
      where: { organizationId: input.organizationId, applicationId: input.applicationId }, take: 2,
    });
    if (handovers.length > 1 || (handovers[0] && (
      handovers[0].offerAcceptanceId !== scope.acceptance.id || !["PENDING_HR_REVIEW", "IN_REVIEW", "APPROVED"].includes(handovers[0].status)
    ))) throw new OfferAmendmentError("The case has conflicting handover evidence. An authorized reconciliation is required.");
    if (handovers[0]) await tx.hrRecruitmentHandover.update({ where: { id: handovers[0].id }, data: {
      offerAcceptanceId: response.id, status: "PENDING_HR_REVIEW", version: { increment: 1 }, approvedById: null, approvedAt: null,
    } });
    const legacy = await tx.offer.updateMany({ where: {
      applicationId: input.applicationId, status: "Accepted", specialConditions: `Governed offer version: ${scope.base.id}`,
    }, data: {
      roleOffered: proposal.positionTitle, salary: `${proposal.salary.toString()} ${proposal.currency}`, startDate,
      workMode: proposal.workMode, probationPeriod: proposal.probationPeriod, offerExpiryDate: proposal.expiresAt,
      specialConditions: `Governed offer version: ${proposal.id}`, candidateDecisionAt: now,
    } });
    if (legacy.count !== 1) throw new OfferAmendmentError("The historical offer summary needs reconciliation.");
    const agreement = await tx.employmentAgreement.findUnique({ where: { applicationId: input.applicationId } });
    if (agreement) await tx.employmentAgreement.update({ where: { id: agreement.id }, data: {
      status: "Draft", activeRevisionId: null, candidateSubmittedAt: null, approvedAt: null, releasedAt: null, releasedByAdminEmail: null,
    } });
    const stage = await tx.hiringStage.updateMany({ where: { applicationId: input.applicationId, stageOrder: 5 },
      data: { status: "Available", unlockedAt: now, approvedAt: null, submittedAt: null } });
    if (stage.count !== 1) throw new OfferAmendmentError("The agreement stage needs reconciliation.");
    await tx.hiringStage.updateMany({ where: { applicationId: input.applicationId, stageOrder: { in: [6, 7, 8] } },
      data: { status: "Locked", unlockedAt: null, approvedAt: null, submittedAt: null } });
    await tx.jobApplication.update({ where: { id: input.applicationId }, data: {
      status: "Agreement Pending", recruitmentStatus: "OFFER_ACCEPTED", currentStageOrder: 5, version: { increment: 1 },
    } });
  }
  const status = input.decision === "ACCEPT" ? "ACCEPTED" : "DECLINED";
  const changed = await tx.hrRecruitmentOfferAmendment.updateMany({ where: {
    id: amendment.id, organizationId: input.organizationId, status: "ISSUED", version: input.expectedVersion,
  }, data: { status, decisionAt: now, acceptedResponseId, candidateDecisionNote, version: { increment: 1 } } });
  if (changed.count !== 1) throw new OfferAmendmentError("The amendment changed before the decision could be saved.");
  const applicant = await tx.applicant.findUniqueOrThrow({ where: { id: input.applicantId } });
  await enqueueHrEmail(tx, { organizationId: input.organizationId, recipient: applicant.email,
    template: status === "ACCEPTED" ? "hr-offer-amendment-accepted" : "hr-offer-amendment-declined",
    subject: "Your offer amendment decision is recorded", payload: { href: "/track", amendmentId: amendment.id },
    idempotencyKey: `offer-amendment-decision:${amendment.id}` });
  await appendHrAudit(tx, { organizationId: input.organizationId, entityType: "HrRecruitmentOfferAmendment", entityId: amendment.id,
    action: `hr.recruitment.offer_amendment.candidate_${status.toLowerCase()}`,
    newValues: { applicantId: input.applicantId, proposedOfferVersionId: proposal.id, acceptedResponseId: acceptedResponseId ?? null } });
  return status;
}
