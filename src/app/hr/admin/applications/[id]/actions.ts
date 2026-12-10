"use server";

import { StageAuthorityError } from "@/lib/hr/recruitment/stage-authority-error";
import { ScreeningOutstandingError } from "@/lib/hr/recruitment/screening-progress";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAuthenticatedUser, requirePermission } from "@/lib/hr/permissions/authorize";
import { createAssessment, updateAssessment } from "@/lib/hr/recruitment/assessments";
import { changeInterview, saveInterviewFeedback, scheduleInterview, submitInterviewFeedback } from "@/lib/hr/recruitment/interviews";
import { approveOffer, createOffer, issueOffer, submitOfferForApproval, rejectOfferApproval } from "@/lib/hr/recruitment/offers";
import { transitionApplication } from "@/lib/hr/recruitment/applications";
import { assertRecruitmentStageAccess } from "@/lib/hr/recruitment/stage-access";
import { prisma } from "@/lib/prisma";
import { enqueueHrEmail } from "@/lib/hr/notifications/outbox";
import { reconcileRecruitmentStageStatus } from "@/lib/hr/recruitment/stage-status";
import { interviewLocalRange } from "@/lib/hr/recruitment/interview-time";

export type RecruitmentActionState = { status: "idle" | "success" | "error"; message?: string };
const success = (message: string): RecruitmentActionState => ({ status: "success", message });
const failure = (error: unknown): RecruitmentActionState => ({
  status: "error",
  message: error instanceof z.ZodError ? "Review the required fields and try again."
    : error instanceof StageAuthorityError ? "Your current role or recruitment assignment does not allow this action."
    : error instanceof ScreeningOutstandingError ? error.message
    : error instanceof Error && error.constructor === Error && !/^(?:NEXT_|Invalid `|\n)/.test(error.message) && error.message.length <= 200 ? error.message
    : "The action could not be completed. Refresh and check the current record before trying again.",
});


export async function transitionApplicationAction(formData: FormData) {
  const input = z.object({
    applicationId: z.string().cuid(),
    expectedVersion: z.coerce.number().int().positive(),
    to: z.enum(["UNDER_REVIEW","INFORMATION_REQUESTED","SHORTLISTED","ON_HOLD","REJECTED","INTERVIEW_PENDING","FINAL_REVIEW","WITHDRAWN","OFFER_DRAFT"]),
    reason: z.string().trim().min(3).max(1000),
  }).parse(Object.fromEntries(formData));
  const auth = await requireAuthenticatedUser();
  await prisma.$transaction(async (tx) => {
      await assertRecruitmentStageAccess(tx, { applicationId: input.applicationId, organizationId: auth.user.organizationId, actorUserId: auth.user.id, stage: 3 });
      const result = await transitionApplication(tx, {
    ...input,
    organizationId: auth.user.organizationId,
    actorUserId: auth.user.id,
    actorRole: auth.roles[0],
  });
      if (input.to === "REJECTED") {
        const application = await tx.jobApplication.findFirstOrThrow({ where: { id: input.applicationId, organizationId: auth.user.organizationId }, include: { applicant: true } });
        await tx.jobApplication.update({ where: { id: application.id }, data: { status: "Rejected" } });
        await enqueueHrEmail(tx, { organizationId: auth.user.organizationId, recipient: application.applicant.email, template: "hr-application-rejected", subject: "Your application update", payload: { applicationId: application.id, recipientName: application.applicant.fullName, href: `/track?applicationId=${encodeURIComponent(application.applicationId)}&email=${encodeURIComponent(application.applicant.email)}` }, idempotencyKey: `application-rejected:${application.id}:${input.expectedVersion}` });
      }
      return result;
  });
  revalidatePath(`/hr/recruitment/${input.applicationId}/tools`);
  revalidatePath(`/hr/recruitment/${input.applicationId}`);
  revalidatePath("/hr/admin/recruitment");
}

export async function reconcileStagesWithStateAction(_state: RecruitmentActionState, formData: FormData): Promise<RecruitmentActionState> {
  try {
    const input = z.object({ applicationId: z.string().cuid(), expectedVersion: z.coerce.number().int().positive() }).parse(Object.fromEntries(formData));
    const auth = await requireAuthenticatedUser();
    await prisma.$transaction(async tx => {
      await assertRecruitmentStageAccess(tx, { applicationId: input.applicationId, organizationId: auth.user.organizationId, actorUserId: auth.user.id, stage: 3 });
      await reconcileRecruitmentStageStatus(tx, { ...input, organizationId: auth.user.organizationId, actorEmail: auth.user.email });
    }, { isolationLevel: 'Serializable' });
    revalidatePath(`/hr/recruitment/${input.applicationId}/tools`);
    revalidatePath(`/hr/recruitment/${input.applicationId}`);
    return success('Recruitment progress synchronized from recorded stage approvals.');
  } catch (error) { return failure(error); }
}

export async function transitionApplicationWithStateAction(
  _state: RecruitmentActionState,
  formData: FormData,
): Promise<RecruitmentActionState> {
  try {
    await transitionApplicationAction(formData);
    return success("Application updated.");
  } catch (error) {
    return failure(error);
  }
}

export async function scheduleInterviewAction(formData: FormData) {
  const input = z.object({
    applicationId: z.string().cuid(),
    title: z.string().trim().min(2),
    startsAt: z.string(),
    endsAt: z.string(),
    timeZone: z.string().trim().min(1),
    location: z.string().trim().optional(),
    meetingUrl: z.string().trim().optional(),
    participantUserIds: z.array(z.string().cuid()).min(1),
    replacesInterviewId: z.string().cuid().optional().or(z.literal("")).transform(value => value || undefined),
  }).parse({ ...Object.fromEntries(formData), participantUserIds: formData.getAll("participantUserIds") });
  const times = interviewLocalRange(input.startsAt, input.endsAt, input.timeZone);
  const auth = await requireAuthenticatedUser();
  await prisma.$transaction(async (tx) => {
      await assertRecruitmentStageAccess(tx, { applicationId: input.applicationId, organizationId: auth.user.organizationId, actorUserId: auth.user.id, stage: 3 });
      return scheduleInterview(tx, {
    ...input,
    ...times,
    meetingUrl: input.meetingUrl || undefined,
    organizationId: auth.user.organizationId,
    actorUserId: auth.user.id,
    actorRole: auth.roles[0],
  }); }, { isolationLevel: 'Serializable' });
  revalidatePath(`/hr/recruitment/${input.applicationId}/tools`);
  revalidatePath(`/hr/recruitment/${input.applicationId}`);
}

export async function scheduleInterviewWithStateAction(
  _state: RecruitmentActionState,
  formData: FormData,
): Promise<RecruitmentActionState> {
  try {
    await scheduleInterviewAction(formData);
    return success("Interview scheduled and invitations queued.");
  } catch (error) {
    return failure(error);
  }
}

export async function manageInterviewWithStateAction(
  _state: RecruitmentActionState,
  formData: FormData,
): Promise<RecruitmentActionState> {
  try {
    const input = z.object({
      interviewId: z.string().cuid(),
      applicationId: z.string().cuid(),
      expectedVersion: z.coerce.number().int().positive(),
      action: z.enum(["RESCHEDULE", "CANCEL", "COMPLETE"]),
      reason: z.string().trim().min(3).max(1000),
      startsAt: z.string().optional(),
      endsAt: z.string().optional(),
      timeZone: z.string().trim().optional(),
    }).parse(Object.fromEntries(formData));
    const times = input.action === 'RESCHEDULE'
      ? interviewLocalRange(input.startsAt ?? '', input.endsAt ?? '', input.timeZone ?? '')
      : { startsAt: undefined, endsAt: undefined };
    const auth = await requireAuthenticatedUser();
    await prisma.$transaction(async (tx) => {
      await assertRecruitmentStageAccess(tx, { applicationId: input.applicationId, organizationId: auth.user.organizationId, actorUserId: auth.user.id, stage: 3 });
      await tx.hrInterview.findFirstOrThrow({ where: { id: input.interviewId, applicationId: input.applicationId, organizationId: auth.user.organizationId } });
      return changeInterview(tx, {
      ...input,
      ...times,
      organizationId: auth.user.organizationId,
      actorUserId: auth.user.id,
      actorRole: auth.roles[0],
    }); });
    revalidatePath(`/hr/recruitment/${input.applicationId}/tools`);
    revalidatePath(`/hr/recruitment/${input.applicationId}`);
    return success(`Interview ${input.action.toLowerCase()} completed.`);
  } catch (error) {
    return failure(error);
  }
}

export async function feedbackWithStateAction(
  _state: RecruitmentActionState,
  formData: FormData,
): Promise<RecruitmentActionState> {
  try {
    const input = z.object({
      interviewId: z.string().cuid(),
      applicationId: z.string().cuid(),
      mode: z.enum(["DRAFT", "SUBMIT"]),
      score: z.coerce.number().min(0).max(100),
      recommendation: z.string().trim().min(2).max(160),
      comments: z.string().trim().max(5000).optional(),
    }).parse(Object.fromEntries(formData));
    const auth = await requireAuthenticatedUser();
    const payload = {
      organizationId: auth.user.organizationId,
      interviewId: input.interviewId,
      interviewerId: auth.user.id,
      scores: { overall: input.score },
      recommendation: input.recommendation,
      comments: input.comments,
    };
    await prisma.$transaction(async (tx) => {
      await assertRecruitmentStageAccess(tx, { applicationId: input.applicationId, organizationId: auth.user.organizationId, actorUserId: auth.user.id, stage: 3 });
      await tx.hrInterview.findFirstOrThrow({ where: { id: input.interviewId, applicationId: input.applicationId, organizationId: auth.user.organizationId } });
      return input.mode === "SUBMIT"
      ? submitInterviewFeedback(tx, payload)
      : saveInterviewFeedback(tx, payload); });
    revalidatePath(`/hr/recruitment/${input.applicationId}/tools`);
    revalidatePath(`/hr/recruitment/${input.applicationId}`);
    return success(input.mode === "SUBMIT" ? "Feedback submitted and locked." : "Feedback draft saved.");
  } catch (error) {
    return failure(error);
  }
}

export async function createAssessmentWithStateAction(
  _state: RecruitmentActionState,
  formData: FormData,
): Promise<RecruitmentActionState> {
  try {
    const input = z.object({
      applicationId: z.string().cuid(),
      assessmentType: z.string().trim().min(2),
      instructions: z.string().trim().min(3),
      evaluatorId: z.string().cuid(),
      dueAt: z.string().optional(),
      replacesAssessmentId: z.string().cuid().optional().or(z.literal("")).transform(value => value || undefined),
    }).parse(Object.fromEntries(formData));
    const auth = await requireAuthenticatedUser();
    await prisma.$transaction(async (tx) => {
      await assertRecruitmentStageAccess(tx, { applicationId: input.applicationId, organizationId: auth.user.organizationId, actorUserId: auth.user.id, stage: 3 });
      return createAssessment(tx, {
      ...input,
      dueAt: input.dueAt ? new Date(input.dueAt) : undefined,
      organizationId: auth.user.organizationId,
      actorUserId: auth.user.id,
      actorRole: auth.roles[0],
    }); });
    revalidatePath(`/hr/recruitment/${input.applicationId}/tools`);
    revalidatePath(`/hr/recruitment/${input.applicationId}`);
    return success("Assessment created and evaluator notified.");
  } catch (error) {
    return failure(error);
  }
}

export async function evaluateAssessmentWithStateAction(
  _state: RecruitmentActionState,
  formData: FormData,
): Promise<RecruitmentActionState> {
  try {
    const input = z.object({
      assessmentId: z.string().cuid(),
      applicationId: z.string().cuid(),
      expectedVersion: z.coerce.number().int().positive(),
      to: z.enum(["IN_PROGRESS", "COMPLETED", "CANCELLED"]),
      score: z.coerce.number().min(0).max(100).optional(),
      outcome: z.string().trim().max(160).optional(),
      comments: z.string().trim().max(5000).optional(),
    }).parse(Object.fromEntries(formData));
    const auth = await requireAuthenticatedUser();
    await prisma.$transaction(async (tx) => {
      await assertRecruitmentStageAccess(tx, { applicationId: input.applicationId, organizationId: auth.user.organizationId, actorUserId: auth.user.id, stage: 3 });
      await tx.hrAssessment.findFirstOrThrow({ where: { id: input.assessmentId, applicationId: input.applicationId, organizationId: auth.user.organizationId } });
      return updateAssessment(tx, {
      ...input,
      organizationId: auth.user.organizationId,
      actorUserId: auth.user.id,
      actorRole: auth.roles[0],
    }); });
    revalidatePath(`/hr/recruitment/${input.applicationId}/tools`);
    revalidatePath(`/hr/recruitment/${input.applicationId}`);
    return success("Assessment updated.");
  } catch (error) {
    return failure(error);
  }
}

export async function createOfferWithStateAction(
  _state: RecruitmentActionState,
  formData: FormData,
): Promise<RecruitmentActionState> {
  try {
    const raw = Object.fromEntries(formData);
    const input = z.object({
      applicationId: z.string().cuid(),
      positionId: z.string().cuid(),
      positionTitle: z.string().trim().min(2),
      departmentId: z.string().cuid(),
      managerId: z.string().cuid().optional().or(z.literal("")),
      legalEntityId: z.string().cuid(),
      employmentType: z.string().trim().min(1),
      gradeId: z.string().cuid().optional().or(z.literal("")),
      salary: z.coerce.number().positive(),
      currency: z.string().trim().length(3),
      payFrequency: z.string().trim().min(1),
      location: z.string().trim().optional(),
      workMode: z.string().trim().min(1),
      startDate: z.string(),
      startKind: z.enum(["DATE_ONLY", "DATE_TIME"]),
      startTime: z.string().optional().or(z.literal("")),
      probationPeriod: z.string().trim().optional(),
      contractType: z.string().trim().min(1),
      expiresAt: z.coerce.date(),
      terms: z.string().trim().min(3),
    }).parse(raw);
    const auth = await requirePermission("offer.create");
    await prisma.$transaction(async (tx) => {
      const application = await assertRecruitmentStageAccess(tx, { applicationId: input.applicationId, organizationId: auth.user.organizationId, actorUserId: auth.user.id, stage: 3 });
      const screening = await tx.hiringStage.findFirst({
        where: { applicationId: application.id, stageOrder: 3, status: { in: ["Approved", "Completed"] } },
        select: { id: true },
      });
      if (application.currentStageOrder !== 4 || !screening) throw new Error("Complete Stage 3 review before drafting an offer.");
      return createOffer(tx, {
      ...input,
      start: { kind: input.startKind, date: input.startDate, time: input.startTime || undefined },
      managerId: input.managerId || undefined,
      gradeId: input.gradeId || undefined,
      allowances: {},
      benefits: {},
      terms: { text: input.terms },
      organizationId: auth.user.organizationId,
      actorUserId: auth.user.id,
      actorRole: auth.roles[0],
    }); });
    revalidatePath(`/hr/recruitment/${input.applicationId}/tools`);
    revalidatePath(`/hr/recruitment/${input.applicationId}`);
    return success("Immutable offer version created.");
  } catch (error) {
    return failure(error);
  }
}

export async function manageOfferWithStateAction(
  _state: RecruitmentActionState,
  formData: FormData,
): Promise<RecruitmentActionState> {
  try {
    const input = z.object({
      offerId: z.string().cuid(),
      applicationId: z.string().cuid(),
      expectedVersion: z.coerce.number().int().positive(),
      operation: z.enum(["SUBMIT", "APPROVE", "REJECT", "ISSUE"]),
      reason: z.string().trim().min(3).max(1000),
    }).parse(Object.fromEntries(formData));
    const permission = input.operation === "SUBMIT" ? "offer.submit" : input.operation === "ISSUE" ? "offer.issue" : "offer.approve";
    const auth = await requirePermission(permission);
    await prisma.$transaction(async (tx) => {
      await tx.hrRecruitmentOffer.findFirstOrThrow({ where: { id: input.offerId, applicationId: input.applicationId, organizationId: auth.user.organizationId } });
      if (!["APPROVE", "REJECT"].includes(input.operation)) await assertRecruitmentStageAccess(tx, { applicationId: input.applicationId, organizationId: auth.user.organizationId, actorUserId: auth.user.id, stage: 3 });
      if (input.operation === "SUBMIT") {
        await submitOfferForApproval(tx, {
          ...input, organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0],
        });
      } else if (input.operation === "REJECT") {
        await rejectOfferApproval(tx, { organizationId: auth.user.organizationId, offerId: input.offerId, actorUserId: auth.user.id, actorRole: auth.roles[0], expectedVersion: input.expectedVersion, reason: input.reason });
      } else if (input.operation === "APPROVE") {
        await approveOffer(tx, {
          organizationId: auth.user.organizationId, offerId: input.offerId, actorUserId: auth.user.id,
          actorRole: auth.roles[0], comments: input.reason, expectedVersion: input.expectedVersion,
        });
      } else {
        const application = await tx.jobApplication.findFirstOrThrow({
          where: { id: input.applicationId, organizationId: auth.user.organizationId },
          include: { applicant: true },
        });
        await issueOffer(tx, {
          organizationId: auth.user.organizationId, offerId: input.offerId, actorUserId: auth.user.id,
          actorRole: auth.roles[0], recipient: application.applicant.email,
          expectedVersion: input.expectedVersion,
        });
      }
    });
    revalidatePath(`/hr/recruitment/${input.applicationId}/tools`);
    revalidatePath(`/hr/recruitment/${input.applicationId}`);
    return success(`Offer ${input.operation.toLowerCase()} completed.`);
  } catch (error) {
    return failure(error);
  }
}
