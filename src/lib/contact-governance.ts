import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from './prisma';
import { getAuthenticatedHrUser } from './hr/auth/session';
import { appendHrAudit } from './hr/audit';
import { nextActiveContactReview, planContactRetention } from './contact-retention';

type Tx = Prisma.TransactionClient;
type Capability = 'SUPPORT' | 'LEGAL' | 'APPROVER' | 'PRIVACY_REVIEW' | 'ERASURE_OPERATOR';
const reference = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{2,159}$/);
const jurisdiction = z.string().regex(/^[A-Z]{2}(?:-[A-Z0-9]{1,12})?$/);
const policyProposalSchema = z.object({ jurisdictionCode: jurisdiction, timezone: z.string().min(3).max(80), version: z.number().int().positive(), months: z.number().int().min(1).max(120), anchor: z.enum(['PURPOSE_COMPLETION', 'LATER_HANDLING']), legalBasisRef: reference, professionalVerificationRef: reference, exceptionRef: reference.nullable(), effectiveFrom: z.coerce.date() }).strict();
const denied = () => new Error('CONTACT_GOVERNANCE_DENIED');
async function databaseTimestamp(tx: Tx) {
  const [row] = await tx.$queryRaw<Array<{ at: Date }>>`SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::timestamp(3) AS "at"`;
  return row.at;
}

async function granted(tx: Tx, organizationId: string, userId: string, capability: Capability, now: Date) {
  const user = await tx.hrUser.findFirst({ where: { id: userId, organizationId, status: 'ACTIVE', deletedAt: null, mfaEnabled: true, mfaSecretEncrypted: { not: null } }, select: { id: true } });
  const grant = await tx.contactAuthorityGrant.findFirst({ where: { organizationId, userId, capability, revokedAt: null, expiresAt: { gt: now } } });
  if (!user || !grant || !reference.safeParse(grant.approvalRef).success) throw denied();
  return grant;
}

async function authorized<T>(capability: Capability, task: (tx: Tx, actor: { organizationId: string; userId: string; authority: Prisma.InputJsonObject }, now: Date) => Promise<T>) {
  const auth = await getAuthenticatedHrUser();
  if (!auth) throw denied();
  return prisma.$transaction(async tx => {
    const now = new Date(), organizationId = auth.user.organizationId, userId = auth.user.id;
    const session = await tx.hrSession.findFirst({ where: { id: auth.sessionId, userId, revokedAt: null, expiresAt: { gt: now } }, select: { id: true } });
    if (!session) throw denied();
    const grant = await granted(tx, organizationId, userId, capability, now);
    return task(tx, { organizationId, userId, authority: { grantId: grant.id, capability, approvalRef: grant.approvalRef, expiresAt: grant.expiresAt.toISOString() } }, now);
  }, { isolationLevel: 'Serializable' });
}

async function enquiry(tx: Tx, organizationId: string, id: string, version?: number) {
  const row = await tx.contactEnquiry.findFirst({ where: { id: z.string().uuid().parse(id), organizationId } });
  if (!row || (version !== undefined && row.governanceVersion !== version)) throw new Error('CONTACT_GOVERNANCE_STALE_OR_NOT_FOUND');
  return row;
}
async function audit(tx: Tx, actor: { organizationId: string; userId: string; authority: Prisma.InputJsonObject }, id: string, action: string, newValues: Prisma.InputJsonObject) {
  await appendHrAudit(tx, { organizationId: actor.organizationId, actorUserId: actor.userId, actorRole: 'CONTACT_AUTHORIZED', entityType: 'ContactEnquiry', entityId: id, action: `contact.${action}`, newValues: { ...newValues, authority: actor.authority } });
}

export async function listContactRetentionReviews() {
  return authorized('SUPPORT', async (tx, actor) => tx.contactEnquiry.findMany({
    where: { organizationId: actor.organizationId, lifecycleState: { not: 'PURGED' } },
    select: { id: true, lifecycleState: true, governanceVersion: true, jurisdictionCode: true, legalHold: true, investigation: true, closedAt: true, lastHandledAt: true, nextReviewAt: true },
    orderBy: [{ nextReviewAt: 'asc' }, { createdAt: 'asc' }], take: 100,
  }));
}

export async function handleContactEnquiry(input: { id: string; expectedVersion: number; action: 'CLOSE' | 'REOPEN' | 'REVIEW' | 'PLACE_HOLD' | 'PLACE_INVESTIGATION' | 'CLASSIFY'; reasonRef: string; jurisdictionCode?: string; purposeCompleted?: boolean }) {
  reference.parse(input.reasonRef);
  const capability = input.action === 'CLASSIFY' ? 'PRIVACY_REVIEW' : ['PLACE_HOLD', 'PLACE_INVESTIGATION'].includes(input.action) ? 'LEGAL' : 'SUPPORT';
  return authorized(capability, async (tx, actor, now) => {
    const row = await enquiry(tx, actor.organizationId, input.id, z.number().int().nonnegative().parse(input.expectedVersion));
    if (row.lifecycleState === 'PURGED') throw denied();
    const data: Prisma.ContactEnquiryUpdateInput = { governanceVersion: { increment: 1 } };
    switch (input.action) {
      case 'CLOSE':
        if (row.lifecycleState !== 'ACTIVE') throw denied();
        if (input.purposeCompleted !== true) throw new Error('CONTACT_PURPOSE_COMPLETION_REQUIRED');
        Object.assign(data, { lifecycleState: 'CLOSED', closedAt: now, lastHandledAt: now, reviewedAt: now, nextReviewAt: null }); break;
      case 'REOPEN':
        if (row.lifecycleState !== 'CLOSED') throw denied();
        Object.assign(data, { lifecycleState: 'ACTIVE', closedAt: null, lastHandledAt: now, reviewedAt: now, nextReviewAt: nextActiveContactReview(now) }); break;
      case 'REVIEW':
        if (row.lifecycleState !== 'ACTIVE') throw denied();
        Object.assign(data, { lastHandledAt: now, reviewedAt: now, nextReviewAt: nextActiveContactReview(now) }); break;
      case 'PLACE_HOLD': data.legalHold = true; break;
      case 'PLACE_INVESTIGATION': data.investigation = true; break;
      case 'CLASSIFY': data.jurisdictionCode = jurisdiction.parse(input.jurisdictionCode); break;
      default: throw denied();
    }
    const updated = await tx.contactEnquiry.update({ where: { id: row.id }, data });
    await audit(tx, actor, row.id, input.action.toLowerCase(), { purposeCompleted: input.action === 'CLOSE' ? true : null, reasonRef: input.reasonRef, previousVersion: row.governanceVersion, version: updated.governanceVersion, jurisdictionCode: updated.jurisdictionCode });
    return { id: row.id, version: updated.governanceVersion, lifecycleState: updated.lifecycleState, nextReviewAt: updated.nextReviewAt };
  });
}

export async function requestContactDecision(input: { id: string; expectedVersion: number; kind: 'HOLD_RELEASE' | 'INVESTIGATION_RELEASE' | 'EXCEPTIONAL_DELETE'; reasonRef: string }) {
  reference.parse(input.reasonRef);
  z.enum(['HOLD_RELEASE', 'INVESTIGATION_RELEASE', 'EXCEPTIONAL_DELETE']).parse(input.kind);
  return authorized(input.kind === 'EXCEPTIONAL_DELETE' ? 'SUPPORT' : 'LEGAL', async (tx, actor) => {
    const row = await enquiry(tx, actor.organizationId, input.id, z.number().int().nonnegative().parse(input.expectedVersion));
    if (row.lifecycleState === 'PURGED' || (input.kind === 'HOLD_RELEASE' && row.legalHold !== true) || (input.kind === 'INVESTIGATION_RELEASE' && row.investigation !== true)) throw denied();
    const decision = await tx.contactGovernanceRequest.create({ data: { organizationId: actor.organizationId, enquiryId: row.id, kind: input.kind, sourceVersion: row.governanceVersion, requestedById: actor.userId, reasonRef: input.reasonRef } });
    await audit(tx, actor, row.id, 'decision.requested', { decisionId: decision.id, kind: input.kind, sourceVersion: row.governanceVersion, reasonRef: input.reasonRef });
    return { id: decision.id, status: decision.status };
  });
}

export async function approveContactDecision(id: string, phase: 'LEGAL' | 'INDEPENDENT') {
  z.string().cuid().parse(id);
  z.enum(['LEGAL', 'INDEPENDENT']).parse(phase);
  return authorized(phase === 'LEGAL' ? 'LEGAL' : 'APPROVER', async (tx, actor, now) => {
    const decision = await tx.contactGovernanceRequest.findFirst({ where: { id, organizationId: actor.organizationId } });
    if (!decision || decision.requestedById === actor.userId) throw denied();
    const row = await enquiry(tx, actor.organizationId, decision.enquiryId, decision.sourceVersion);
    if (phase === 'LEGAL') {
      if (decision.status !== 'PENDING') throw denied();
      await tx.contactGovernanceRequest.update({ where: { id }, data: { status: 'LEGAL_APPROVED', legalApprovedById: actor.userId } });
    } else {
      if (decision.status !== 'LEGAL_APPROVED' || !decision.legalApprovedById || decision.legalApprovedById === actor.userId) throw denied();
      await granted(tx, actor.organizationId, decision.legalApprovedById, 'LEGAL', now);
      const release = decision.kind !== 'EXCEPTIONAL_DELETE';
      await tx.contactGovernanceRequest.update({ where: { id }, data: { status: release ? 'EXECUTED' : 'APPROVED', independentApprovedById: actor.userId, completedAt: release ? now : null } });
      if (release) await tx.contactEnquiry.update({ where: { id: row.id }, data: { ...(decision.kind === 'HOLD_RELEASE' ? { legalHold: false } : { investigation: false }), governanceVersion: { increment: 1 } } });
    }
    await audit(tx, actor, row.id, 'decision.approved', { decisionId: id, phase, kind: decision.kind });
    return { id, phase };
  });
}

type PolicyProposal = { jurisdictionCode: string; timezone: string; version: number; months: number; anchor: 'PURPOSE_COMPLETION' | 'LATER_HANDLING'; legalBasisRef: string; professionalVerificationRef: string; exceptionRef?: string; effectiveFrom: Date };
export async function reviewContactRetentionPolicy(input: PolicyProposal) {
  jurisdiction.parse(input.jurisdictionCode); reference.parse(input.legalBasisRef); reference.parse(input.professionalVerificationRef);
  if (/^NG(?:-|$)/.test(input.jurisdictionCode) && input.timezone !== 'Africa/Lagos') throw new Error('CONTACT_NIGERIA_TIMEZONE_REQUIRED');
  z.number().int().min(1).max(120).parse(input.months); z.number().int().positive().parse(input.version);
  z.enum(['PURPOSE_COMPLETION', 'LATER_HANDLING']).parse(input.anchor); z.date().parse(input.effectiveFrom);
  z.string().min(3).max(80).parse(input.timezone); new Intl.DateTimeFormat('en-CA', { timeZone: input.timezone }).format(new Date());
  if (input.exceptionRef) reference.parse(input.exceptionRef);
  if (/^NG(?:-|$)/.test(input.jurisdictionCode) && (input.months > 6 || input.anchor !== 'PURPOSE_COMPLETION') && !input.exceptionRef) throw new Error('CONTACT_NIGERIA_LEGAL_EXCEPTION_REQUIRED');
  return authorized('PRIVACY_REVIEW', async (tx, actor) => {
    const policyProposal: Prisma.InputJsonObject = { jurisdictionCode: input.jurisdictionCode, timezone: input.timezone, version: input.version, months: input.months, anchor: input.anchor, legalBasisRef: input.legalBasisRef, professionalVerificationRef: input.professionalVerificationRef, exceptionRef: input.exceptionRef ?? null, effectiveFrom: input.effectiveFrom.toISOString() };
    const review = await tx.contactRetentionReview.create({ data: { organizationId: actor.organizationId, reviewedById: actor.userId, policyProposal, createdAt: await databaseTimestamp(tx) } });
    await appendHrAudit(tx, { organizationId: actor.organizationId, actorUserId: actor.userId, actorRole: 'CONTACT_AUTHORIZED', entityType: 'ContactRetentionReview', entityId: review.id, action: 'contact.policy.reviewed', newValues: { ...policyProposal, authority: actor.authority } });
    return { id: review.id };
  });
}

export async function approveContactRetentionPolicy(reviewId: string) {
  z.string().cuid().parse(reviewId);
  return authorized('APPROVER', async (tx, actor, now) => {
    const review = await tx.contactRetentionReview.findFirst({ where: { id: reviewId, organizationId: actor.organizationId }, include: { approvedPolicy: { select: { id: true } } } });
    if (!review || review.approvedPolicy || review.reviewedById === actor.userId) throw denied();
    await granted(tx, actor.organizationId, review.reviewedById, 'PRIVACY_REVIEW', now);
    const input = policyProposalSchema.parse(review.policyProposal);
    const { timezone, ...policyData } = input;
    const policy = await tx.contactRetentionPolicy.create({ data: { ...policyData, organizationId: actor.organizationId, reviewId: review.id, qualifiedReviewedById: review.reviewedById, independentApprovedById: actor.userId, approvedAt: await databaseTimestamp(tx) } });
    await appendHrAudit(tx, { organizationId: actor.organizationId, actorUserId: actor.userId, actorRole: 'CONTACT_AUTHORIZED', entityType: 'ContactRetentionPolicy', entityId: policy.id, action: 'contact.policy.approved', newValues: { jurisdictionCode: policy.jurisdictionCode, timezone, version: policy.version, months: policy.months, legalBasisRef: policy.legalBasisRef, professionalVerificationRef: policy.professionalVerificationRef, authority: actor.authority } });
    return { id: policy.id, version: policy.version };
  });
}

/** Current DB payload redaction only. Not physical erasure of backups or mailbox copies. */
export async function eraseContactPayload(input: { id: string; expectedVersion: number; policyId: string; exceptionalDecisionId?: string }) {
  if (process.env.CONTACT_RETENTION_DELETE_ENABLED !== 'true' || !reference.safeParse(process.env.CONTACT_RETENTION_ERASURE_APPROVAL_REFERENCE).success) throw new Error('CONTACT_ERASURE_ACTIVATION_REQUIRED');
  return authorized('ERASURE_OPERATOR', async (tx, actor, now) => {
    const row = await enquiry(tx, actor.organizationId, input.id, z.number().int().nonnegative().parse(input.expectedVersion));
    if (row.legalHold !== false || row.investigation !== false || row.lifecycleState === 'PURGED') throw denied();
    const policy = await tx.contactRetentionPolicy.findFirst({ where: { id: input.policyId, organizationId: actor.organizationId, jurisdictionCode: row.jurisdictionCode ?? '', approvedAt: { lte: now }, effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] } });
    if (!policy || !policy.reviewId || !['PURPOSE_COMPLETION', 'LATER_HANDLING'].includes(policy.anchor)) throw denied();
    const recordedReview = await tx.contactRetentionReview.findFirst({ where: { id: policy.reviewId, organizationId: actor.organizationId, reviewedById: policy.qualifiedReviewedById } });
    if (!recordedReview) throw denied();
    const reviewed = policyProposalSchema.parse(recordedReview.policyProposal);
    for (const field of ['jurisdictionCode', 'version', 'months', 'anchor', 'legalBasisRef', 'professionalVerificationRef', 'exceptionRef'] as const) if (reviewed[field] !== policy[field]) throw new Error('CONTACT_POLICY_PROVENANCE_REQUIRED');
    if (reviewed.effectiveFrom.getTime() !== policy.effectiveFrom.getTime() || recordedReview.createdAt > policy.approvedAt) throw new Error('CONTACT_POLICY_PROVENANCE_REQUIRED');
    await granted(tx, actor.organizationId, policy.qualifiedReviewedById, 'PRIVACY_REVIEW', now);
    await granted(tx, actor.organizationId, policy.independentApprovedById, 'APPROVER', now);
    let decision;
    if (input.exceptionalDecisionId) {
      decision = await tx.contactGovernanceRequest.findFirst({ where: { id: input.exceptionalDecisionId, organizationId: actor.organizationId, enquiryId: row.id, kind: 'EXCEPTIONAL_DELETE', status: 'APPROVED', sourceVersion: row.governanceVersion } });
      if (!decision?.legalApprovedById || !decision.independentApprovedById) throw denied();
      await granted(tx, actor.organizationId, decision.legalApprovedById, 'LEGAL', now);
      await granted(tx, actor.organizationId, decision.independentApprovedById, 'APPROVER', now);
    } else {
      const plan = planContactRetention({ lifecycle: row.lifecycleState === 'CLOSED' ? 'CLOSED' : row.lifecycleState === 'ACTIVE' ? 'ACTIVE' : 'UNKNOWN', closedAt: row.closedAt, lastHandledAt: row.lastHandledAt, legalHold: row.legalHold, investigation: row.investigation, jurisdictionCode: row.jurisdictionCode }, now, { ...policy, timezone: reviewed.timezone, anchor: policy.anchor as 'PURPOSE_COMPLETION' | 'LATER_HANDLING' });
      if (plan.disposition !== 'EXPIRED_LEGAL_AND_AUTHORITY_REVIEW_REQUIRED') throw denied();
    }
    // Preserve the delivery outcome, including uncertainty. Empty contentHash
    // makes every old-ID payload conflict, retaining the no-replay boundary.
    await tx.contactEnquiry.update({ where: { id: row.id }, data: { payloadEncrypted: '', recipient: '', contentHash: '', providerMessageId: null, failureReason: null, lifecycleState: 'PURGED', closedAt: null, lastHandledAt: null, reviewedAt: null, nextReviewAt: null, governanceVersion: { increment: 1 } } });
    if (decision) await tx.contactGovernanceRequest.update({ where: { id: decision.id }, data: { status: 'EXECUTED', completedAt: now } });
    await audit(tx, actor, row.id, 'payload.redacted', { policyId: policy.id, decisionId: decision?.id ?? null, currentDatabaseFieldsOnly: true, replayTombstoneRetained: true });
    return { id: row.id, currentDatabasePayloadRedacted: true, allCopiesErased: false };
  });
}
