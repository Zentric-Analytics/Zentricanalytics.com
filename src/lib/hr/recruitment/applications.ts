import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { appendHrAudit } from "../audit";
import { createStageRows } from "@/lib/workflow";
import { enqueueHrEmail } from "../notifications/outbox";
import { nextRecruitmentPublicNumber } from "./public-number";
import { assertApplicationTransition, type RecruitmentApplicationStatus } from "./states";
import { requireVacancyIntake } from './vacancy-intake';
import { lockVerifiedCandidateIntake } from './candidate-intake-identity';
import { reapplicationForIntake } from './recruitment-exceptions';
import { CandidateIntakeUnavailable } from './candidate-intake-policy';

export const applicationSubmissionInput = z.object({
  organizationId: z.string().cuid(),
  vacancyId: z.string().cuid(),
  idempotencyKey: z.string().trim().min(16).max(160),
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  middleInitial: z.string().trim().max(4).optional(),
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  phone: z.string().trim().min(7).max(32).optional(),
  location: z.string().trim().max(160).optional(),
  workModePreference: z.string().trim().max(32).optional(),
  experienceLevel: z.string().trim().max(80).optional(),
  skills: z.array(z.string().trim().min(1).max(80)).max(100).default([]),
  portfolioUrl: z.string().url().max(2048).optional(),
  message: z.string().trim().max(10_000).optional(),
  answers: z.record(z.string().min(1).max(120), z.unknown()).default({}),
  documentIds: z.array(z.string().cuid()).max(30).default([]),
  privacyConsent: z.literal(true),
  intakeSessionToken: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
});

type RecruitmentClient = Prisma.TransactionClient;

export async function submitApplication(
  tx: RecruitmentClient,
  rawInput: z.input<typeof applicationSubmissionInput>,
  now = new Date(),
) {
  const input = applicationSubmissionInput.parse(rawInput);
  const verified = await lockVerifiedCandidateIntake(tx, input.organizationId, input.intakeSessionToken ?? '', input.vacancyId);
  const applicant = verified.identity.applicant;
  if (applicant.email.trim().toLowerCase() !== input.email || applicant.firstName !== input.firstName || applicant.lastName !== input.lastName) {
    throw new CandidateIntakeUnavailable();
  }
  const existing = await tx.jobApplication.findUnique({ where: { submissionKey: input.idempotencyKey } });
  if (existing) {
    if (existing.organizationId !== input.organizationId || existing.vacancyId !== input.vacancyId ||
        existing.candidateIdentityId !== verified.identity.id || existing.applicantId !== applicant.id) {
      throw new CandidateIntakeUnavailable();
    }
    return existing;
  }

  const { vacancy, reviewer: owner } = await requireVacancyIntake(tx, input.vacancyId, input.organizationId, now);
  const reapplicationGrantId = await reapplicationForIntake(tx, { organizationId: input.organizationId, vacancyId: input.vacancyId,
    candidateIdentityId: verified.identity.id, applicantId: applicant.id, policy: verified.policy });

  const applicationReference = await nextRecruitmentPublicNumber(tx, "APPLICATION", now);
  const application = await tx.jobApplication.create({
    data: {
      organizationId: input.organizationId,
      vacancyId: vacancy.id,
      applicationId: applicationReference,
      applicationReference,
      submissionKey: input.idempotencyKey,
      applicantId: applicant.id,
      candidateIdentityId: verified.identity.id,
      reapplicationGrantId,
      roleAppliedFor: vacancy.title,
      workModePreference: input.workModePreference,
      experienceLevel: input.experienceLevel,
      skills: input.skills.join(", "),
      portfolioUrl: input.portfolioUrl,
      message: input.message,
      privacyConsent: true,
      status: "Pending Review",
      recruitmentStatus: "PENDING_REVIEW",
      assignedHiringTeamId: vacancy.hiringTeamId,
      applicationOwnerId: owner.id,
    },
  });
  await createStageRows(application.id, tx);
  if (Object.keys(input.answers).length) {
    await tx.hrApplicationAnswer.createMany({
      data: Object.entries(input.answers).map(([questionKey, answer]) => ({
        applicationId: application.id,
        questionKey,
        answer: answer as Prisma.InputJsonValue,
      })),
    });
  }
  const correlationId = crypto.randomUUID();
  await tx.hrApplicationStageHistory.create({
    data: {
      organizationId: input.organizationId,
      applicationId: application.id,
      newState: "PENDING_REVIEW",
      actorType: "APPLICANT",
      reason: "Application submitted",
      source: "PUBLIC_PORTAL",
      correlationId,
    },
  });
  await tx.hrApplicationReviewTask.create({
    data: {
      organizationId: input.organizationId,
      applicationId: application.id,
      hiringTeamId: vacancy.hiringTeamId,
      ownerUserId: owner.id,
      idempotencyKey: `application-review:${application.id}`,
    },
  });
  await appendHrAudit(tx, {
    organizationId: input.organizationId,
    entityType: "JobApplication",
    entityId: application.id,
    action: "hr.recruitment.application.submitted",
    newValues: { applicationReference, vacancyNumber: vacancy.vacancyNumber, status: "PENDING_REVIEW" },
    reason: "Applicant submitted an application",
    correlationId,
  });
  await enqueueHrEmail(tx, {
    organizationId: input.organizationId,
    recipient: input.email,
    template: "hr-application-confirmation",
    subject: `Application received: ${vacancy.title}`,
    payload: { applicationReference, vacancyNumber: vacancy.vacancyNumber, recipientName: applicant.fullName, href: `/track?applicationId=${encodeURIComponent(application.applicationId)}&email=${encodeURIComponent(input.email)}` },
    idempotencyKey: `application-confirmation:${application.id}`,
  });

  await enqueueHrEmail(tx, {
      organizationId: input.organizationId,
      recipient: owner.email,
      template: "hr-new-application",
      subject: `New application: ${applicationReference}`,
      payload: { applicationReference, vacancyNumber: vacancy.vacancyNumber, href: `/hr/recruitment/${application.id}` },
      idempotencyKey: `new-application:${application.id}:${owner.id}`,
  });
  return application;
}

export async function transitionApplication(
  tx: RecruitmentClient,
  input: {
    organizationId: string;
    applicationId: string;
    actorUserId?: string;
    actorRole?: string;
    actorType?: 'APPLICANT';
    expectedVersion: number;
    to: RecruitmentApplicationStatus;
    reason: string;
  },
) {
  await tx.$queryRaw`SELECT id FROM "JobApplication" WHERE id = ${input.applicationId} AND "organizationId" = ${input.organizationId} FOR UPDATE`;
  const application = await tx.jobApplication.findFirstOrThrow({
    where: { id: input.applicationId, organizationId: input.organizationId, deletedAt: null },
    include: { applicant: { select: { email: true } }, offer: { select: { status: true } } },
  });
  if (input.actorType === 'APPLICANT' && input.to !== 'WITHDRAWN') throw new Error("Only withdrawal is available to the applicant.");
  if (input.actorType !== 'APPLICANT' && !input.actorUserId) throw new Error("A staff actor is required.");
  if (input.to === 'WITHDRAWN' && application.recruitmentStatus === 'WITHDRAWN' && application.status === 'Withdrawn') return application;
  const from = application.recruitmentStatus as RecruitmentApplicationStatus;
  if (input.to === 'WITHDRAWN') {
    const accepted = await tx.hrRecruitmentOffer.findFirst({ where: { organizationId: input.organizationId,
      applicationId: application.id, status: 'ACCEPTED' }, select: { id: true } });
    if (!application.vacancyId || application.offer?.status === 'Accepted' || accepted ||
        ['Hired', 'Rejected', 'Agreement Pending', 'Onboarding Pending'].includes(application.status)) {
      throw new Error("Withdrawal requires authorized review of the current employment terms.");
    }
  }
  assertApplicationTransition(from, input.to);
  const result = await tx.jobApplication.updateMany({
    where: { id: application.id, organizationId: input.organizationId, version: input.expectedVersion },
    data: { recruitmentStatus: input.to, status: input.to === 'WITHDRAWN' ? 'Withdrawn' : undefined, version: { increment: 1 } },
  });
  if (result.count !== 1) throw new Error("Application changed concurrently. Reload and try again.");
  if (input.to === 'WITHDRAWN') {
    const scope = { organizationId: input.organizationId, applicationId: application.id };
    await tx.hrApplicationReviewTask.updateMany({ where: { ...scope, status: { in: ['OPEN', 'WAITING_ON_CANDIDATE'] } }, data: { status: 'CANCELLED', completedAt: new Date() } });
    await tx.hrInterview.updateMany({ where: { ...scope, status: 'SCHEDULED' }, data: { status: 'CANCELLED', version: { increment: 1 } } });
    await tx.hrAssessment.updateMany({ where: { ...scope, status: { in: ['PENDING', 'IN_PROGRESS'] } }, data: { status: 'CANCELLED', version: { increment: 1 } } });
    await enqueueHrEmail(tx, { organizationId: input.organizationId, recipient: application.applicant.email,
      template: 'hr-application-withdrawn', subject: 'Application withdrawn', payload: { href: '/track', applicationReference: application.applicationReference ?? application.applicationId },
      idempotencyKey: `application-withdrawn:${application.id}` });
  }
  const correlationId = crypto.randomUUID();
  await tx.hrApplicationStageHistory.create({
    data: {
      organizationId: input.organizationId,
      applicationId: application.id,
      previousState: from,
      newState: input.to,
      actorId: input.actorUserId,
      actorType: input.actorType ?? "HR_USER",
      reason: input.reason,
      source: "USER",
      correlationId,
    },
  });
  await appendHrAudit(tx, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    entityType: "JobApplication",
    entityId: application.id,
    action: `hr.recruitment.application.${input.to.toLowerCase()}`,
    previousValues: { status: from, version: application.version },
    newValues: { status: input.to, version: application.version + 1 },
    reason: input.reason,
    correlationId,
  });
  return { ...application, status: input.to === 'WITHDRAWN' ? 'Withdrawn' : application.status, recruitmentStatus: input.to, version: application.version + 1 };
}
