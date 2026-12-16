import type { HrCandidateIntakePolicy, JobApplication, Prisma } from '@prisma/client';
import { appendHrAudit } from '../audit';
import { enqueueHrEmail } from '../notifications/outbox';
import { lockNamedHrEligibility } from './hr-authority-lock';
import { CandidateIntakeUnavailable, lockIntakePolicy, currentIntakePolicy } from './candidate-intake-policy';
import { requireVacancyIntake, findIntakeReviewer, verifyIntakeReviewer } from './vacancy-intake';
import { hasCurrentPrimaryAdminAuthority } from '../permissions/primary-admin';

type Tx = Prisma.TransactionClient;
type CaseScope = { organizationId: string; applicationId: string };
type CaseActor = CaseScope & { actorUserId: string };

const terminalStatus = ['REJECTED', 'WITHDRAWN', 'OFFER_DECLINED', 'OFFER_EXPIRED', 'TRANSFERRED_TO_HR'];
const requiresDecision = ['REJECTED', 'WITHDRAWN'];

export function isActiveCandidateCase(status: string | null) {
  return status === null || !terminalStatus.includes(status);
}

async function requiresCaseExceptionAuthority(tx: Tx, input: CaseActor, vacancyId: string, policy: HrCandidateIntakePolicy) {
  if (policy.approvedByUserId === input.actorUserId) {
    if (await tx.hrUser.findFirst({ where: { id: input.actorUserId, organizationId: input.organizationId,
      status: 'ACTIVE', deletedAt: null, mfaEnabled: true, mfaSecretEncrypted: { not: null } }, select: { id: true } })) return 'OWNER';
    throw new CandidateIntakeUnavailable();
  }
  if (await hasCurrentPrimaryAdminAuthority(tx, input, 'application.review')) return 'PRIMARY_ADMIN';
  await lockNamedHrEligibility(tx, input.organizationId, vacancyId, input.actorUserId);
  if (!await tx.hrVacancy.findFirst({ where: { id: vacancyId, organizationId: input.organizationId, responsibleHrUserId: input.actorUserId,
    responsibleHrUser: { organizationId: input.organizationId, status: 'ACTIVE', deletedAt: null, mfaEnabled: true,
      mfaSecretEncrypted: { not: null }, roles: { some: { revokedAt: null, role: { organizationId: input.organizationId,
        key: { in: ['ADMIN', 'HR_ADMIN'] }, permissions: { some: { permission: { organizationId: input.organizationId, key: 'application.review' } } } } } } } },
    select: { id: true } })) throw new CandidateIntakeUnavailable();
  return 'NAMED_HR';
}

async function lockIdentityCase(tx: Tx, input: CaseScope) {
  const before = await tx.jobApplication.findFirst({ where: { id: input.applicationId, organizationId: input.organizationId, deletedAt: null } });
  if (!before?.candidateIdentityId) throw new CandidateIntakeUnavailable();
  await tx.$queryRaw`SELECT id FROM "HrCandidateIdentity" WHERE id = ${before.candidateIdentityId}
    AND "organizationId" = ${input.organizationId} FOR UPDATE`;
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "JobApplication" WHERE id = ${before.id}
    AND "organizationId" = ${input.organizationId} AND "deletedAt" IS NULL FOR UPDATE`;
  if (rows.length !== 1) throw new CandidateIntakeUnavailable();
  return tx.jobApplication.findFirstOrThrow({ where: { id: before.id, organizationId: input.organizationId,
    candidateIdentity: { id: before.candidateIdentityId, organizationId: input.organizationId, applicantId: before.applicantId, revokedAt: null } } });
}

async function requirePrecontractCase(tx: Tx, application: JobApplication) {
  const [governed, agreement, conversion] = await Promise.all([
    tx.hrRecruitmentOffer.findFirst({ where: { organizationId: application.organizationId!, applicationId: application.id,
      OR: [{ status: { in: ['ACCEPTED', 'ISSUED'] } }, { acceptedVersionId: { not: null } }] }, select: { id: true } }),
    tx.employmentAgreement.findUnique({ where: { applicationId: application.id }, select: { id: true } }),
    tx.hrEmployee.findUnique({ where: { recruitmentApplicationId: application.id }, select: { id: true } }),
  ]);
  if (governed || agreement || conversion) throw new CandidateIntakeUnavailable();
}

export async function permitReapplication(
  tx: Tx, input: CaseActor & { intendedVacancyId: string; expectedVersion: number; reason: string; expiresAt: Date },
) {
  const now = new Date();
  const reason = input.reason.trim();
  const policy = await lockIntakePolicy(tx, input.organizationId, now);
  if (policy.reapplicationMode !== 'SAME_VACANCY_APPROVED' || input.expiresAt <= now ||
      (policy.effectiveTo && input.expiresAt > policy.effectiveTo) || reason.length < 3 || reason.length > 500) {
    throw new CandidateIntakeUnavailable();
  }
  const previous = await lockIdentityCase(tx, input);
  if (!previous.candidateIdentityId || previous.version !== input.expectedVersion || previous.vacancyId !== input.intendedVacancyId ||
      !requiresDecision.includes(previous.recruitmentStatus ?? '')) throw new CandidateIntakeUnavailable();
  await requirePrecontractCase(tx, previous);
  const authorityKind = await requiresCaseExceptionAuthority(tx, input, input.intendedVacancyId, policy);
  await requireVacancyIntake(tx, input.intendedVacancyId, input.organizationId, now);
  const scope = { organizationId: input.organizationId, candidateIdentityId: previous.candidateIdentityId, intendedVacancyId: input.intendedVacancyId };
  const eligible = await tx.hrRecruitmentReapplication.findFirst({
    where: { ...scope, previousApplicationId: previous.id, previousCaseVersion: previous.version, revokedAt: null,
      expiresAt: { gt: now }, successor: null },
  });
  if (eligible) throw new CandidateIntakeUnavailable();
  const grant = await tx.hrRecruitmentReapplication.create({
    data: { ...scope, previousApplicationId: previous.id, previousCaseVersion: previous.version,
      policyId: policy.id, authorizedByUserId: input.actorUserId, authorityKind, reason, expiresAt: input.expiresAt },
  });
  await appendHrAudit(tx, { organizationId: input.organizationId, actorUserId: input.actorUserId,
    entityType: 'HrRecruitmentReapplication', entityId: grant.id, action: 'hr.recruitment.reapplication.granted',
    newValues: { previousApplicationId: previous.id, intendedVacancyId: input.intendedVacancyId, caseVersion: previous.version,
      policyId: policy.id, authorityKind, expiresAt: grant.expiresAt.toISOString() }, reason });
  return grant.id;
}

export async function revokeReapplication(tx: Tx, input: CaseActor & { grantId: string }) {
  const policy = await lockIntakePolicy(tx, input.organizationId, new Date());
  const previous = await lockIdentityCase(tx, input);
  if (!previous.vacancyId) throw new CandidateIntakeUnavailable();
  await requiresCaseExceptionAuthority(tx, input, previous.vacancyId, policy);
  const revoked = await tx.hrRecruitmentReapplication.updateMany({
    where: { id: input.grantId, organizationId: input.organizationId, previousApplicationId: previous.id,
      candidateIdentityId: previous.candidateIdentityId!, revokedAt: null, successor: null },
    data: { revokedAt: new Date() },
  });
  if (revoked.count !== 1) throw new CandidateIntakeUnavailable();
  await appendHrAudit(tx, { organizationId: input.organizationId, actorUserId: input.actorUserId,
    entityType: 'HrRecruitmentReapplication', entityId: input.grantId, action: 'hr.recruitment.reapplication.revoked',
    reason: 'Authorized reviewer revoked an unused grant' });
}

/** Called after locking a proven identity and before creating a new vacancy application. */
export async function reapplicationForIntake(tx: Tx, input: {
  organizationId: string; vacancyId: string; candidateIdentityId: string; applicantId: string; policy: HrCandidateIntakePolicy;
}) {
  const scope = { organizationId: input.organizationId, vacancyId: input.vacancyId, candidateIdentityId: input.candidateIdentityId };
  // A case attached before this identity model is not implicitly bound to the new proof.
  if (await tx.jobApplication.findFirst({ where: { organizationId: input.organizationId, vacancyId: input.vacancyId,
    applicantId: input.applicantId, candidateIdentityId: null }, select: { id: true } })) throw new CandidateIntakeUnavailable();
  const cases = await tx.jobApplication.findMany({ where: scope, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
  if (cases.some(row => isActiveCandidateCase(row.recruitmentStatus))) throw new CandidateIntakeUnavailable();
  const previous = cases[0];
  if (!previous) return null;
  if (previous.recruitmentStatus === 'TRANSFERRED_TO_HR') throw new CandidateIntakeUnavailable();
  if (!requiresDecision.includes(previous.recruitmentStatus ?? '')) return null;
  if (input.policy.reapplicationMode !== 'SAME_VACANCY_APPROVED' || previous.deletedAt) throw new CandidateIntakeUnavailable();
  await tx.$queryRaw`SELECT id FROM "JobApplication" WHERE id = ${previous.id} AND "organizationId" = ${input.organizationId} FOR SHARE`;
  const locked = await tx.jobApplication.findFirst({ where: { ...scope, id: previous.id, version: previous.version,
    deletedAt: null, recruitmentStatus: { in: requiresDecision } }, select: { id: true } });
  if (!locked) throw new CandidateIntakeUnavailable();
  const grant = await tx.hrRecruitmentReapplication.findFirst({
    where: { organizationId: input.organizationId, candidateIdentityId: input.candidateIdentityId,
      intendedVacancyId: input.vacancyId, previousApplicationId: previous.id, previousCaseVersion: previous.version,
      policyId: input.policy.id, revokedAt: null, successor: null, expiresAt: { gt: new Date() } },
    orderBy: { authorizedAt: 'desc' },
  });
  if (!grant) throw new CandidateIntakeUnavailable();
  const current = await requiresCaseExceptionAuthority(tx, {
    organizationId: input.organizationId, applicationId: previous.id, actorUserId: grant.authorizedByUserId,
  }, input.vacancyId, input.policy);
  if (current !== grant.authorityKind) throw new CandidateIntakeUnavailable();
  return grant.id;
}

export async function requestRecruitmentException(tx: Tx, input: CaseScope & {
  requestedCaseVersion: number; kind: 'APPEAL' | 'CONTRACT_WITHDRAWAL_REVIEW';
}) {
  await tx.$queryRaw`SELECT id FROM "JobApplication" WHERE id = ${input.applicationId}
    AND "organizationId" = ${input.organizationId} AND "deletedAt" IS NULL FOR UPDATE`;
  const application = await tx.jobApplication.findFirstOrThrow({ where: { id: input.applicationId,
    organizationId: input.organizationId, deletedAt: null, candidateIdentity: { organizationId: input.organizationId, revokedAt: null } } });
  if (application.version !== input.requestedCaseVersion || !application.vacancyId) throw new CandidateIntakeUnavailable();
  const accepted = await tx.hrRecruitmentOffer.findFirst({ where: { applicationId: application.id, organizationId: input.organizationId,
    acceptedVersionId: { not: null } }, select: { id: true } });
  if (input.kind === 'APPEAL' ? !requiresDecision.includes(application.recruitmentStatus ?? '') : application.recruitmentStatus !== 'OFFER_ACCEPTED' || !accepted) {
    throw new CandidateIntakeUnavailable();
  }
  const existing = await tx.hrRecruitmentException.findFirst({
    where: { organizationId: input.organizationId, applicationId: application.id, kind: input.kind,
      ...(input.kind === 'CONTRACT_WITHDRAWAL_REVIEW' ? { status: 'HELD_FOR_CONTRACT_REVIEW' } : { requestedCaseVersion: application.version }) },
  });
  if (existing) return existing;
  const policy = await currentIntakePolicy(tx, input.organizationId, new Date());
  const eligibleEarlyAppeal = policy?.appealMode === 'EARLY_REJECTED_STAGE1_ONLY' &&
    application.currentStageOrder === 1 && application.recruitmentStatus === 'REJECTED' && !accepted;
  const request = await tx.hrRecruitmentException.create({ data: { organizationId: input.organizationId,
    applicationId: application.id, requestedCaseVersion: application.version, kind: input.kind,
    status: input.kind === 'CONTRACT_WITHDRAWAL_REVIEW' ? 'HELD_FOR_CONTRACT_REVIEW' :
      eligibleEarlyAppeal ? 'PENDING_REVIEW' : 'HELD_FOR_POLICY' } });
  await appendHrAudit(tx, { organizationId: input.organizationId, entityType: 'HrRecruitmentException', entityId: request.id,
    action: 'hr.recruitment.exception.requested', reason: 'Applicant requested scoped review',
    newValues: { applicationId: application.id, kind: input.kind, status: request.status } });
  const vacancy = await tx.hrVacancy.findFirst({ where: { id: application.vacancyId, organizationId: input.organizationId },
    select: { responsibleHrUser: { select: { organizationId: true, status: true, deletedAt: true, email: true } } } });
  const reviewer = vacancy?.responsibleHrUser;
  if (reviewer?.organizationId === input.organizationId && reviewer.status === 'ACTIVE' && !reviewer.deletedAt) {
    await enqueueHrEmail(tx, { organizationId: input.organizationId, recipient: reviewer.email,
      template: 'hr-recruitment-stage-submitted', subject: 'An application review request requires your attention',
      payload: { applicationId: application.id, href: `/hr/recruitment/${application.id}/exceptions` },
      idempotencyKey: `recruitment-exception:${request.id}` });
  }
  return request;
}

export async function reopenGovernedAppeal(tx: Tx, input: CaseActor & { exceptionId: string; decisionReason: string }) {
  const now = new Date();
  const decisionReason = input.decisionReason.trim();
  const policy = await lockIntakePolicy(tx, input.organizationId, now);
  const application = await lockIdentityCase(tx, input);
  if (policy.appealMode !== 'EARLY_REJECTED_STAGE1_ONLY' || !application.vacancyId || !application.candidateIdentityId ||
      application.recruitmentStatus !== 'REJECTED' || application.currentStageOrder !== 1 ||
      decisionReason.length < 3 || decisionReason.length > 500) throw new CandidateIntakeUnavailable();
  await requirePrecontractCase(tx, application);
  await requiresCaseExceptionAuthority(tx, input, application.vacancyId, policy);
  const vacancy = await tx.hrVacancy.findFirstOrThrow({ where: { id: application.vacancyId, organizationId: input.organizationId } });
  const reviewer = await findIntakeReviewer(tx, vacancy, now);
  if (!reviewer) throw new CandidateIntakeUnavailable();
  await verifyIntakeReviewer(tx, vacancy, reviewer, now);
  const claims = await tx.jobApplication.findMany({ where: { organizationId: input.organizationId,
    candidateIdentityId: application.candidateIdentityId, vacancyId: vacancy.id, id: { not: application.id } }, select: { recruitmentStatus: true } });
  if (claims.some(row => isActiveCandidateCase(row.recruitmentStatus))) throw new CandidateIntakeUnavailable();
  const decided = await tx.hrRecruitmentException.updateMany({ where: { id: input.exceptionId, organizationId: input.organizationId,
    applicationId: application.id, requestedCaseVersion: application.version, kind: 'APPEAL', status: 'PENDING_REVIEW' }, data: {
    status: 'APPROVED_REOPEN', decisionReason, decidedByUserId: input.actorUserId, decisionPolicyId: policy.id, decidedAt: now,
  } });
  if (decided.count !== 1) throw new CandidateIntakeUnavailable();
  const restored = await tx.hiringStage.updateMany({ where: { applicationId: application.id, stageOrder: 1, status: 'Rejected' },
    data: { status: 'Under Review' } });
  if (restored.count !== 1) throw new CandidateIntakeUnavailable();
  await tx.jobApplication.update({ where: { id: application.id }, data: { version: { increment: 1 },
    applicationOwnerId: reviewer.id, status: 'Pending Review', recruitmentStatus: 'PENDING_REVIEW' } });
  await tx.hrApplicationReviewTask.create({ data: { organizationId: input.organizationId, applicationId: application.id,
    hiringTeamId: vacancy.hiringTeamId, ownerUserId: reviewer.id, idempotencyKey: `appeal-reopen:${input.exceptionId}` } });
  await tx.hrApplicationStageHistory.create({ data: { organizationId: input.organizationId, applicationId: application.id,
    previousState: 'REJECTED', newState: 'PENDING_REVIEW', actorId: input.actorUserId, actorType: 'HR_USER',
    reason: decisionReason, source: 'APPEAL', correlationId: input.exceptionId } });
  await appendHrAudit(tx, { organizationId: input.organizationId, actorUserId: input.actorUserId,
    entityType: 'HrRecruitmentException', entityId: input.exceptionId, action: 'hr.recruitment.appeal.reopened',
    reason: decisionReason, newValues: { applicationId: application.id, policyId: policy.id, previousCaseVersion: application.version } });
  const applicant = await tx.applicant.findUniqueOrThrow({ where: { id: application.applicantId }, select: { email: true } });
  await enqueueHrEmail(tx, { organizationId: input.organizationId, recipient: applicant.email, template: 'hr-application-confirmation',
    subject: 'Your application has returned to review', payload: { href: '/track' }, idempotencyKey: `appeal-reopened:${input.exceptionId}` });
}
