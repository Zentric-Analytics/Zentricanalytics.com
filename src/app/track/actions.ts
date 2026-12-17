"use server";

import type { Prisma } from "@prisma/client";
import { PrivateUploadContentError } from "@/lib/private-upload-validation";
import { invalidateDocumentVerification } from "@/lib/hr/recruitment/verification-evidence";
import { notifyRecruitmentStageSubmitted } from "@/lib/hr/recruitment/stage-notifications";
import { stage2CorrectionUploads, Stage2CorrectionChanged, Stage2DocumentChanged, stage2DocumentKinds } from "@/lib/hr/recruitment/stage2-corrections";
import { isCurrentRecruitmentStage } from "@/lib/hr/recruitment/stage-review";
import { readAgreementCorrection, readStageOneCorrection } from "@/lib/hr/recruitment/candidate-corrections";
import { agreementContentDigest, requireAgreementOffer } from "@/lib/hr/recruitment/agreement-revisions";
import { findIntakeReviewer, verifyIntakeReviewer } from "@/lib/hr/recruitment/vacancy-intake";
import { lockHrAuthority } from "@/lib/hr/recruitment/hr-authority-lock";
import { transitionApplication } from "@/lib/hr/recruitment/applications";
import { requestRecruitmentException } from "@/lib/hr/recruitment/recruitment-exceptions";
import { z } from "zod";
import { redirect } from "next/navigation";
import { candidateSessionToken, setCandidateSession, clearCandidateSession, CANDIDATE_SESSION_SECONDS } from "@/lib/candidate-session";
import { hasStage3InstructionResponse, lockCandidateStage, nextSubmissionVersion } from "@/lib/candidate-submission";
import { candidateUploadsTooLarge, CANDIDATE_UPLOAD_MESSAGE } from "@/lib/candidate-upload-limits";
import { candidateValidationErrors, correctionSignature, correctionValuesSchema } from "@/lib/candidate-validation";
import { headers } from "next/headers";
import { prisma } from "@/lib/prisma";
import { maskGeneric, randomDigits, randomToken, sha256 } from "@/lib/security";
import { sendAndRecordEmail } from "@/lib/email";
import { accessCodeEmail } from "../../lib/email-templates";
import {
  stage2SubmissionSchema,
  stage3SubmissionSchema,
  toStage2SubmissionPayload,
  toStage3SubmissionPayload,
  parseStage3Metadata,
  stage5CandidateSubmissionSchema,
  toStage5SubmissionPayload,
  stage6CandidateSchema,
  toStage6SubmissionPayload,
  stage7CandidateSchema,
  toStage7SubmissionPayload,
} from "../../lib/hiring";
import {
  deletePrivateUpload,
  savePrivateUpload,
  applicantUploadMetadata,
  validateCvFile,
  validateIdentityDocumentFile,
  validateOnboardingDocumentFile,
} from "../../lib/storage";
import { checkRateLimit } from "@/lib/rate-limit";
import { accessCodeRateLimitConfig } from "@/lib/access-code-config";
import { enqueueHrEmail } from "../../lib/hr/notifications/outbox";
import { cleanupStage6UploadsSafely, stage6EligibilityEvidenceMayBeSubmitted, Stage6SubmissionBlocked } from "@/lib/hr/recruitment/stage6-submission-safety";

type RedirectStatus = "requested" | "limited" | "error";

function trackUrl(
  status: RedirectStatus,
  applicationId: string,
  email: string,
) {
  const params = new URLSearchParams({ applicationId, email });
  params.set(status === "requested" ? "requested" : status, "1");
  const path = status === "requested" ? "/track/verify" : "/track";
  return `${path}?${params.toString()}`;
}

function verifyUrl(applicationId: string, email: string) {
  const params = new URLSearchParams({
    applicationId,
    email,
    requested: "1",
    verified: "0",
  });
  return `/track/verify?${params.toString()}`;
}

function candidateApplicationLookup(applicationId: string) {
  return {
    deletedAt: null,
    OR: [{ applicationId }, { applicationReference: applicationId }],
  };
}

function safeDiagnostics(event: string, diagnostics: Record<string, unknown>) {
  console.info("trackAccessCode", { event, ...diagnostics });
}

export async function requestAccessCode(formData: FormData) {
  const applicationId = String(formData.get("applicationId") ?? "").trim();
  const email = String(formData.get("email") ?? "")
    .trim()
    .toLowerCase();
  const h = await headers();
  const ipHash = sha256(h.get("x-forwarded-for") ?? "unknown");
  const baseDiagnostics = {
    requestReceived: true,
    applicationIdPresent: applicationId.length > 0,
    applicationIdHash: applicationId
      ? maskGeneric(sha256(applicationId)).slice(0, 12)
      : null,
    emailPresent: email.length > 0,
    emailHash: email ? maskGeneric(sha256(email)).slice(0, 12) : null,
  };
  let destination = "";

  try {
    const limit = await checkRateLimit({
      scope: "access-code-request",
      key: `${applicationId}:${email}:${ipHash}`,
      limit: accessCodeRateLimitConfig.requestLimit(),
      windowMs: accessCodeRateLimitConfig.windowMs(),
    });
    safeDiagnostics("request", {
      ...baseDiagnostics,
      rateLimitAllowed: limit.allowed,
    });

    const app = await prisma.jobApplication.findFirst({
      where: candidateApplicationLookup(applicationId),
      include: { applicant: true },
    });
    const matchingApplicationFound = Boolean(
      app && app.applicant.email.toLowerCase() === email,
    );

    if (!limit.allowed) {
      if (app && matchingApplicationFound) {
        await prisma.auditLog.create({
          data: {
            applicationId: app.id,
            actorType: "applicant",
            actorRef: "masked-email",
            action: "Access code request rate limited",
            metadata: { scope: "access-code-request" },
          },
        });
      }
      safeDiagnostics("requestLimited", {
        ...baseDiagnostics,
        rateLimitAllowed: false,
        matchingApplicationFound,
        accessCodeCreated: false,
        emailAttempted: false,
        emailStatus: "not-attempted",
        redirectStatus: "limited",
      });
      destination = trackUrl("limited", applicationId, email);
    } else {
      let emailAttempted = false;
      let emailStatus = "not-attempted";
      let accessCodeCreated = false;
      if (app && matchingApplicationFound) {
        const code = randomDigits();
        await prisma.applicationAccessCode.create({
          data: {
            applicationId: app.id,
            codeHash: sha256(code),
            expiresAt: new Date(Date.now() + 10 * 60 * 1000),
          },
        });
        accessCodeCreated = true;
        await prisma.auditLog.create({
          data: {
            applicationId: app.id,
            actorType: "applicant",
            actorRef: "masked-email",
            action: "Access code requested",
          },
        });
        emailAttempted = true;
        try {
          const accessEmail = accessCodeEmail({
            applicationId: app.applicationId,
            candidateName: app.applicant.fullName,
            accessCode: code,
          });
          const emailRecord = await sendAndRecordEmail({
            applicationId: app.id,
            to: email,
            template: "access-code",
            ...accessEmail,
          });
          emailStatus = emailRecord.status;
          if (emailRecord.status === "failed") {
            await prisma.auditLog.create({
              data: {
                applicationId: app.id,
                actorType: "system",
                action: "Access code email delivery failed",
                metadata: { template: "access-code" },
              },
            });
            safeDiagnostics("requestComplete", {
              ...baseDiagnostics,
              rateLimitAllowed: true,
              matchingApplicationFound,
              accessCodeCreated,
              emailAttempted,
              emailStatus,
              redirectStatus: "error",
            });
            destination = trackUrl("error", applicationId, email);
          }
        } catch (error) {
          emailStatus = "failed";
          await prisma.auditLog.create({
            data: {
              applicationId: app.id,
              actorType: "system",
              action: "Access code email delivery failed",
              metadata: {
                template: "access-code",
                errorName: error instanceof Error ? error.name : "UnknownError",
              },
            },
          });
          safeDiagnostics("emailRecordFailure", {
            ...baseDiagnostics,
            rateLimitAllowed: true,
            matchingApplicationFound,
            accessCodeCreated,
            emailAttempted: true,
            emailStatus,
            redirectStatus: "error",
            errorName: error instanceof Error ? error.name : "UnknownError",
          });
          destination = trackUrl("error", applicationId, email);
        }
      }
      if (!destination.includes("error=1")) {
        safeDiagnostics("requestComplete", {
          ...baseDiagnostics,
          rateLimitAllowed: true,
          matchingApplicationFound,
          accessCodeCreated,
          emailAttempted,
          emailStatus,
          redirectStatus: "requested",
        });
        destination = trackUrl("requested", applicationId, email);
      }
    }
  } catch (error) {
    safeDiagnostics("requestError", {
      ...baseDiagnostics,
      rateLimitAllowed: null,
      matchingApplicationFound: null,
      accessCodeCreated: false,
      emailAttempted: false,
      emailStatus: "failed",
      redirectStatus: "error",
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    destination = trackUrl("error", applicationId, email);
  }

  redirect(destination || trackUrl("error", applicationId, email));
}

export async function verifyAccessCode(formData: FormData) {
  const applicationId = String(formData.get("applicationId") ?? "").trim();
  const email = String(formData.get("email") ?? "")
    .trim()
    .toLowerCase();
  const code = String(formData.get("code") ?? "").trim();
  const h = await headers();
  const ipHash = sha256(h.get("x-forwarded-for") ?? "unknown");
  const failedUrl = verifyUrl(applicationId, email);
  const limit = await checkRateLimit({
    scope: "access-code-verify",
    key: `${applicationId}:${email}:${ipHash}`,
    limit: accessCodeRateLimitConfig.verifyLimit(),
    windowMs: accessCodeRateLimitConfig.windowMs(),
  });
  if (!limit.allowed) redirect(failedUrl);
  const app = await prisma.jobApplication.findFirst({
    where: candidateApplicationLookup(applicationId),
    include: { applicant: true },
  });
  if (!app || app.applicant.email.toLowerCase() !== email) redirect(failedUrl);
  const access = await prisma.applicationAccessCode.findFirst({
    where: {
      applicationId: app.id,
      codeHash: sha256(code),
      usedAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: "desc" },
  });
  if (!access) redirect(failedUrl);
  const token = randomToken();
  const consumed = await prisma.$transaction(async tx => {
    const claimed = await tx.applicationAccessCode.updateMany({
      where: { id: access.id, usedAt: null, expiresAt: { gt: new Date() }, application: { deletedAt: null } },
      data: {
        usedAt: new Date(), verifiedSessionTokenHash: sha256(token),
        sessionExpiresAt: new Date(Date.now() + CANDIDATE_SESSION_SECONDS * 1000),
      },
    });
    if (claimed.count !== 1) return false;
    await tx.auditLog.create({ data: {
      applicationId: app.id, actorType: "applicant", actorRef: "masked-email", action: "Access code verified",
    } });
    return true;
  });
  if (!consumed) redirect(failedUrl);
  await setCandidateSession(token);
  redirect("/track/portal");
}

function portalUrl(params: Record<string, string>) {
  const search = new URLSearchParams(params);
  return `/track/portal?${search.toString()}`;
}

class CandidateEvidenceBlocked extends Error {}

export async function submitStageOneCorrection(formData: FormData) {
  const session = await candidateSessionToken();
  if (!session) redirect("/track?verified=0");
  const access = await prisma.applicationAccessCode.findFirst({
    where: { verifiedSessionTokenHash: sha256(session), sessionExpiresAt: { gt: new Date() }, application: { deletedAt: null } },
    include: { application: { include: { stages: { where: { stageOrder: 1 } } } } },
  });
  const application = access?.application;
  const stage = application?.stages[0];
  const correction = readStageOneCorrection(stage?.metadata);
  const expected = String(formData.get("expectedSubmissionId") ?? "");
  if (stage && stage.status === "Under Review" && expected) {
    const latest = await prisma.stageSubmission.findFirst({ where: { stageId: stage.id }, orderBy: { version: 'desc' }, select: { payload: true } });
    const marker = z.object({ correctedFromSubmissionId: z.string() }).safeParse(latest?.payload);
    if (marker.success && marker.data.correctedFromSubmissionId === expected) {
      redirect(portalUrl({ stage: "1", success: "stage1_correction_submitted" }));
    }
  }
  if (!application?.organizationId || !application.vacancyId || !stage || !correction ||
      expected !== correction.submissionId || stage.status !== "Correction Requested") {
    redirect(portalUrl({ stage: "1", error: "stage1_correction_changed" }));
  }
  const values = Object.fromEntries(correction.fields.filter(field => field !== "cv")
    .map(field => [field, formData.get(field)]));
  const parsed = correctionValuesSchema.safeParse(values);
  const signature = correctionSignature.safeParse(formData.get("signatureName"));
  const file = formData.get("cv");
  const needsCv = correction.fields.includes("cv");
  const fileError = needsCv ? validateCvFile(file instanceof File ? file : null) : null;
  if (!parsed.success || !signature.success || formData.get("signatureConsent") !== "on" || fileError) {
    const fieldErrors = candidateValidationErrors("stage1Correction", formData);
    if (fileError) fieldErrors.cv = fileError;
    return { fieldErrors };
  }
  const organizationId = application.organizationId;
  const vacancyId = application.vacancyId;
  const h = await headers();
  let uploaded: Awaited<ReturnType<typeof savePrivateUpload>> | null = null;
  try {
    if (needsCv && file instanceof File) uploaded = await savePrivateUpload(file, application.applicationId);
    const upload = uploaded;
    await prisma.$transaction(async tx => {
      const current = await lockCandidateStage(tx, { applicationId: application.id, stageId: stage.id, stageOrder: 1, session });
      const request = readStageOneCorrection(current.metadata);
      const previous = await tx.stageSubmission.findFirstOrThrow({ where: { stageId: stage.id }, orderBy: { version: 'desc' }, include: { documents: { include: { uploadedDocument: true } } } });
      if (current.status !== "Correction Requested" || !request || request.submissionId !== expected ||
          previous.id !== expected || JSON.stringify(request) !== JSON.stringify(correction) ||
          !previous.payload || typeof previous.payload !== 'object' || Array.isArray(previous.payload)) {
        throw new Error("The correction request changed.");
      }
      await lockHrAuthority(tx, organizationId, vacancyId);
      const vacancy = await tx.hrVacancy.findFirstOrThrow({ where: { id: vacancyId, organizationId } });
      const now = new Date();
      const reviewer = await findIntakeReviewer(tx, vacancy, now);
      if (!reviewer) throw new Error("A current reviewer is required.");
      await verifyIntakeReviewer(tx, vacancy, reviewer, now);
      const submission = await tx.stageSubmission.create({ data: { stageId: stage.id, version: previous.version + 1,
        status: "Under Review", submittedAt: now, payload: { ...previous.payload, ...parsed.data,
          signatureName: signature.data, correctedFromSubmissionId: previous.id } } });
      for (const document of previous.documents) {
        if (!upload || document.uploadedDocument.kind !== 'Stage 1 CV') {
          await tx.applicantDocument.create({ data: { submissionId: submission.id, uploadedDocumentId: document.uploadedDocumentId, status: document.status } });
        }
      }
      if (upload && file instanceof File) {
        const document = await tx.uploadedDocument.create({ data: { applicationId: application.id, kind: "Stage 1 CV",
          fileName: file.name, mimeType: file.type || "application/octet-stream", sizeBytes: file.size, ...applicantUploadMetadata(upload) } });
        await tx.applicantDocument.create({ data: { submissionId: submission.id, uploadedDocumentId: document.id } });
      }
      await tx.electronicSignature.create({ data: { submissionId: submission.id, typedName: signature.data,
        confirmed: true, ipHash: sha256(h.get("x-forwarded-for") ?? "unknown"), userAgent: (h.get("user-agent") ?? "unknown").slice(0, 500) } });
      await tx.hiringStage.update({ where: { id: stage.id }, data: { status: "Under Review", submittedAt: now } });
      await tx.jobApplication.update({ where: { id: application.id }, data: { status: "Pending Review", recruitmentStatus: "PENDING_REVIEW",
        applicationOwnerId: reviewer.id, message: parsed.data.message, skills: parsed.data.skills, portfolioUrl: parsed.data.portfolioUrl,
        version: { increment: 1 } } });
      await tx.hrApplicationReviewTask.updateMany({ where: { organizationId, applicationId: application.id, status: "WAITING_ON_CANDIDATE" },
        data: { status: "SUPERSEDED", completedAt: now } });
      await tx.hrApplicationReviewTask.create({ data: { organizationId, applicationId: application.id, hiringTeamId: vacancy.hiringTeamId,
        ownerUserId: reviewer.id, idempotencyKey: `application-review:${submission.id}` } });
      await tx.hrApplicationStageHistory.create({ data: { organizationId, applicationId: application.id, previousState: "INFORMATION_REQUESTED",
        newState: "PENDING_REVIEW", actorType: "APPLICANT", reason: "Stage 1 correction submitted", source: "PUBLIC_PORTAL", correlationId: submission.id } });
      await tx.auditLog.create({ data: { applicationId: application.id, actorType: "applicant", actorRef: "masked-email",
        action: "Applicant resubmitted Stage 1 correction", metadata: { previousSubmissionId: previous.id, submissionId: submission.id } } });
      await enqueueHrEmail(tx, { organizationId, recipient: reviewer.email, template: "hr-recruitment-stage-submitted",
        subject: "A corrected application is ready for review", payload: { applicationId: application.id, stage: 1, href: `/hr/recruitment/${application.id}` },
        idempotencyKey: `stage-submitted:${submission.id}:${reviewer.id}` });
    }, { isolationLevel: "Serializable" });
  } catch (error) {
    if (error instanceof PrivateUploadContentError) return { fieldErrors: { cv: "Choose a valid résumé that matches its file extension." } };
    if (uploaded) {
      const location = uploaded;
      const recorded = await prisma.uploadedDocument.findFirst({ where: { applicationId: application.id, storageKey: location.storageKey }, select: { id: true } })
        .then(row => Boolean(row), () => null);
      if (recorded === false) await deletePrivateUpload(location.storageKey, location.provider, location).catch(() => undefined);
    }
    redirect(portalUrl({ stage: "1", error: "stage1_correction_changed" }));
  }
  redirect(portalUrl({ stage: "1", success: "stage1_correction_submitted" }));
}

export async function withdrawCandidateApplication(formData: FormData) {
  const session = await candidateSessionToken();
  if (!session) redirect("/track?verified=0");
  const input = z.object({ confirmation: z.literal("on"), expectedVersion: z.coerce.number().int().positive() }).safeParse(Object.fromEntries(formData));
  if (!input.success) redirect(portalUrl({ error: "withdrawal_not_available" }));
  try {
    await prisma.$transaction(async tx => {
      const tokenHash = sha256(session);
      const access = await tx.applicationAccessCode.findFirst({ where: { verifiedSessionTokenHash: tokenHash, sessionExpiresAt: { gt: new Date() }, application: { deletedAt: null } },
        select: { application: { select: { id: true, organizationId: true } } } });
      if (!access?.application.organizationId) throw new Error("A current session is required.");
      const { id, organizationId } = access.application;
      await tx.$queryRaw`SELECT id FROM "JobApplication" WHERE id = ${id} AND "organizationId" = ${organizationId} FOR UPDATE`;
      if (!await tx.applicationAccessCode.findFirst({ where: { applicationId: id, verifiedSessionTokenHash: tokenHash,
        sessionExpiresAt: { gt: new Date() }, application: { deletedAt: null } }, select: { id: true } })) throw new Error("Session changed.");
      await transitionApplication(tx, { organizationId, applicationId: id, expectedVersion: input.data.expectedVersion,
        actorType: "APPLICANT", to: "WITHDRAWN", reason: "Candidate withdrew the application" });
    }, { isolationLevel: "Serializable" });
  } catch {
    redirect(portalUrl({ error: "withdrawal_not_available" }));
  }
  redirect(portalUrl({ success: "application_withdrawn" }));
}

export async function requestCandidateException(formData: FormData) {
  const session = await candidateSessionToken();
  if (!session) redirect("/track?verified=0");
  const input = z.object({ expectedVersion: z.coerce.number().int().positive(),
    kind: z.enum(["APPEAL", "CONTRACT_WITHDRAWAL_REVIEW"]) }).safeParse(Object.fromEntries(formData));
  if (!input.success) redirect(portalUrl({ error: "exception_request_unavailable" }));
  try {
    await prisma.$transaction(async tx => {
      const sessionHash = sha256(session);
      const authorization = { verifiedSessionTokenHash: sessionHash, sessionExpiresAt: { gt: new Date() },
        application: { deletedAt: null } };
      const access = await tx.applicationAccessCode.findFirst({ where: authorization,
        select: { application: { select: { id: true, organizationId: true } } } });
      const application = access?.application;
      if (!application?.organizationId) throw new Error("A current session is required.");
      await tx.$queryRaw`SELECT id FROM "JobApplication" WHERE id = ${application.id} AND
        "organizationId" = ${application.organizationId} FOR UPDATE`;
      if (!await tx.applicationAccessCode.findFirst({ where: { ...authorization, applicationId: application.id,
        sessionExpiresAt: { gt: new Date() } }, select: { id: true } })) throw new Error("Session changed.");
      await requestRecruitmentException(tx, { applicationId: application.id, organizationId: application.organizationId,
        kind: input.data.kind, requestedCaseVersion: input.data.expectedVersion });
    }, { isolationLevel: "Serializable" });
  } catch {
    redirect(portalUrl({ error: "exception_request_unavailable" }));
  }
  redirect(portalUrl({ success: "exception_request_recorded" }));
}

export async function submitStage2(formData: FormData) {
  const session = await candidateSessionToken();
  if (!session) redirect("/track?verified=0");
  const parsed = stage2SubmissionSchema.safeParse(
    Object.fromEntries(formData.entries()),
  );
  const files: { field: keyof typeof stage2DocumentKinds; file: File; kind: string }[] = [];
  const fieldErrors = candidateValidationErrors("stage2", formData);
  for (const field of Object.keys(stage2DocumentKinds) as (keyof typeof stage2DocumentKinds)[]) {
    const file = formData.get(field);
    if (file instanceof File && file.size > 0) {
      const error = validateIdentityDocumentFile(file, "Choose a valid file.");
      if (error) fieldErrors[field] = error;
      files.push({ field, file, kind: stage2DocumentKinds[field] });
    } else if (field === "primaryIdDocument" && formData.get("reusePrimaryIdDocument") !== "on") {
      fieldErrors[field] = "Upload your primary ID document.";
    }
  }
  if (parsed.success && (files.some(item => item.field === "secondaryIdDocument") || formData.get("reuseSecondaryIdDocument") === "on")) {
    if (!parsed.data.secondaryIdType) fieldErrors.secondaryIdType = "Select the secondary ID type.";
    if (!parsed.data.secondaryIdNumber) fieldErrors.secondaryIdNumber = "Enter the secondary ID number.";
  }
  if (!parsed.success || Object.keys(fieldErrors).length || candidateUploadsTooLarge(formData)) return { fieldErrors };

  const access = await prisma.applicationAccessCode.findFirst({
    where: {
      verifiedSessionTokenHash: sha256(session),
      sessionExpiresAt: { gt: new Date() },
      application: { deletedAt: null },
    },
    include: { application: { include: { stages: true, applicant: true } } },
  });
  if (!access) redirect("/track?verified=0");
  const application = access.application;
  const stage1 = application.stages.find((stage) => stage.stageOrder === 1);
  const stage2 = application.stages.find((stage) => stage.stageOrder === 2);
  if (!stage2 || stage1?.status !== "Approved" || stage2.status === "Locked")
    redirect(portalUrl({ stage: "2", error: "stage2_locked" }));
  if (
    !isCurrentRecruitmentStage(application, 2) ||
    !["Available", "In Progress", "Correction Requested"].includes(
      stage2.status,
    )
  )
    redirect(portalUrl({ stage: "2", error: "stage2_not_open" }));

  const saved: Array<{ file: File; kind: string } & Awaited<ReturnType<typeof savePrivateUpload>>> = [];
  let uploadField: keyof typeof stage2DocumentKinds | undefined;
  try {
    for (const item of files) {
      uploadField = item.field;
      const stored = await savePrivateUpload(item.file, application.id);
      saved.push({ ...item, ...stored });
    }
    await prisma.$transaction(async (tx) => {
      const current = await lockCandidateStage(tx, { applicationId: application.id, stageId: stage2.id, stageOrder: 2, session });
      const reused = await stage2CorrectionUploads(tx, application.id, current, formData, saved.map(item => item.kind));
      const version = await nextSubmissionVersion(tx, stage2.id);
      const submission = await tx.stageSubmission.create({
        data: {
          stageId: stage2.id,
          version,
          payload: toStage2SubmissionPayload(parsed.data),
          status: "Under Review",
          submittedAt: new Date(),
        },
      });
      for (const item of saved) {
        const uploaded = await tx.uploadedDocument.create({
          data: {
            applicationId: application.id,
            kind: item.kind,
            fileName: item.file.name,
            mimeType: item.file.type || "application/octet-stream",
            sizeBytes: item.file.size,
            ...applicantUploadMetadata(item),
          },
        });
        await tx.applicantDocument.create({
          data: {
            submissionId: submission.id,
            uploadedDocumentId: uploaded.id,
            status: "Submitted",
          },
        });
      }
      for (const uploadedDocumentId of reused) {
        await tx.applicantDocument.create({ data: { submissionId: submission.id, uploadedDocumentId, status: "Submitted" } });
      }
      await tx.electronicSignature.create({
        data: {
          submissionId: submission.id,
          typedName: parsed.data.signatureName,
          confirmed: true,
        },
      });
      await tx.hiringStage.update({
        where: { id: stage2.id },
        data: { status: "Under Review", submittedAt: new Date() },
      });
      await tx.jobApplication.update({
        where: { id: application.id },
        data: {
          status: "Candidate Information Required",
          currentStageOrder: 2,
        },
      });
      await tx.auditLog.create({
        data: {
          applicationId: application.id,
          actorType: "applicant",
          actorRef: "masked-email",
          action: "Applicant submitted Stage 2",
          metadata: { documentsUploaded: saved.length, documentsReused: reused.length, submissionId: submission.id },
        },
      });
      await notifyRecruitmentStageSubmitted(tx, { applicationId: application.id, stage: 2, submissionId: submission.id });
    });
  } catch (error) {
    await Promise.all(
      saved.map((item) => deletePrivateUpload(item.storageKey, item.provider, item)),
    );
    if (error instanceof PrivateUploadContentError && uploadField) {
      return { fieldErrors: { [uploadField]: "Choose a valid file that matches its extension." } };
    }
    if (error instanceof Stage2CorrectionChanged) redirect(portalUrl({ stage: "2", error: "stage2_correction_changed" }));
    if (error instanceof Stage2DocumentChanged) {
      return { fieldErrors: { [error.field]: "This previous file is unavailable. Please select a replacement." } };
    }
    console.info("stage2SubmissionFailure", {
      applicationFound: true,
      stage2Found: true,
      filesCleaned: saved.length,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    redirect(portalUrl({ stage: "2", error: "stage2_submit_failed" }));
  }
  redirect(portalUrl({ stage: "2", success: "stage2_submitted" }));
}

export async function submitStage3(formData: FormData) {
  const session = await candidateSessionToken();
  if (candidateUploadsTooLarge(formData)) return { fieldErrors: { assessmentFile: CANDIDATE_UPLOAD_MESSAGE } };
  const diagnostics: Record<string, unknown> = {
    candidateStage3SubmitRequested: true,
    sessionValid: false,
    uploadAttempted: false,
    uploadSaved: false,
    dbWriteSucceeded: false,
    redirectStatus: null,
  };
  const parsed = stage3SubmissionSchema.safeParse(
    Object.fromEntries(formData.entries()),
  );
  const upload =
    formData.get("assessmentFile") instanceof File
      ? (formData.get("assessmentFile") as File)
      : null;
  if (!parsed.success) return { fieldErrors: candidateValidationErrors("stage3", formData) };
  const access = await prisma.applicationAccessCode.findFirst({
    where: {
      verifiedSessionTokenHash: sha256(session),
      sessionExpiresAt: { gt: new Date() },
      application: { deletedAt: null },
    },
    include: { application: { include: { stages: true, applicant: true } } },
  });
  diagnostics.sessionValid = Boolean(access);
  if (!access) redirect("/track?verified=0");
  const application = access.application;
  const stage3 = application.stages.find((stage) => stage.stageOrder === 3);
  const metadata = parseStage3Metadata(stage3?.metadata);
  if (
    !stage3 ||
    !["Available", "In Progress", "Correction Requested", "Submitted", "Under Review"].includes(
      stage3.status,
    )
  )
    redirect(portalUrl({ stage: "3", error: "stage3_not_open" }));
  if (["Submitted", "Under Review"].includes(stage3.status) && await hasStage3InstructionResponse(prisma, stage3.id))
    redirect(portalUrl({ stage: "3", error: "stage3_not_open" }));
  if (!metadata.releasedAt)
    redirect(portalUrl({ stage: "3", error: "stage3_not_released" }));
  const fieldErrors: Record<string, string> = {};
  if (metadata.requiresCandidateResponse && !parsed.data.availability) {
    fieldErrors.availability = "Enter your availability or confirmation.";
  }
  const fileError =
    upload && upload.size > 0
      ? validateCvFile(upload)
      : metadata.requiresUpload
        ? "Upload the requested Stage 3 assessment file."
        : null;
  if (fileError) fieldErrors.assessmentFile = fileError;
  if (Object.keys(fieldErrors).length) return { fieldErrors };
  const saved: Array<{ file: File; kind: string } & Awaited<ReturnType<typeof savePrivateUpload>>> = [];
  try {
    if (upload && upload.size > 0) {
      diagnostics.uploadAttempted = true;
      const stored = await savePrivateUpload(upload, application.id);
      saved.push({
        file: upload,
        kind: "Stage 3 Assessment Upload",
        ...stored,
      });
      diagnostics.uploadSaved = true;
    }
    await prisma.$transaction(async (tx) => {
      const currentStage = await lockCandidateStage(tx, { applicationId: application.id, stageId: stage3.id, stageOrder: 3, session, allowStage3Review: true });
      if (["Submitted", "Under Review"].includes(currentStage.status) && await hasStage3InstructionResponse(tx, currentStage.id)) {
        throw new Error("A Stage 3 instruction response is already under review.");
      }
      if (JSON.stringify(currentStage.metadata) !== JSON.stringify(stage3.metadata)) throw new Error("Screening instructions changed.");
      const version = await nextSubmissionVersion(tx, stage3.id);
      const submission = await tx.stageSubmission.create({
        data: {
          stageId: stage3.id,
          version,
          payload: toStage3SubmissionPayload(parsed.data),
          status: "Under Review",
          submittedAt: new Date(),
        },
      });
      for (const item of saved) {
        const uploaded = await tx.uploadedDocument.create({
          data: {
            applicationId: application.id,
            kind: item.kind,
            fileName: item.file.name,
            mimeType: item.file.type || "application/octet-stream",
            sizeBytes: item.file.size,
            ...applicantUploadMetadata(item),
          },
        });
        await tx.applicantDocument.create({
          data: {
            submissionId: submission.id,
            uploadedDocumentId: uploaded.id,
            status: "Submitted",
          },
        });
      }
      await tx.hiringStage.update({
        where: { id: stage3.id },
        data: { status: "Under Review", submittedAt: new Date() },
      });
      await tx.jobApplication.update({
        where: { id: application.id },
        data: { status: "Screening", currentStageOrder: 3 },
      });
      await tx.auditLog.create({
        data: {
          applicationId: application.id,
          actorType: "applicant",
          actorRef: "masked-email",
          action: "Applicant submitted Stage 3",
          metadata: { uploadProvided: saved.length > 0 },
        },
      });
      await notifyRecruitmentStageSubmitted(tx, { applicationId: application.id, stage: 3, submissionId: submission.id });
    });
    diagnostics.dbWriteSucceeded = true;
    diagnostics.redirectStatus = "success";
    console.info("candidateStage3SubmitDiagnostics", diagnostics);
  } catch (error) {
    await Promise.all(
      saved.map((item) => deletePrivateUpload(item.storageKey, item.provider, item)),
    );
    diagnostics.redirectStatus = "error";
    diagnostics.errorName =
      error instanceof Error ? error.name : "UnknownError";
    console.info("candidateStage3SubmitDiagnostics", diagnostics);
    if (error instanceof PrivateUploadContentError) return { fieldErrors: { assessmentFile: "Choose a valid assessment file that matches its extension." } };
    redirect(portalUrl({ stage: "3", error: "stage3_submit_failed" }));
  }
  redirect(portalUrl({ stage: "3", success: "stage3_submitted" }));
}

export async function submitOfferDecision(formData: FormData) {
  const { offerDecisionSchema } = await import("../../lib/hiring");
  const { StageActionError } = await import("../../lib/workflow");
  const session = await candidateSessionToken();
  const diagnostics: Record<string, unknown> = {
    candidateOfferDecisionRequested: true,
    sessionValid: false,
    decisionType: String(formData.get("decision") ?? ""),
    decisionAccepted: false,
    dbWriteSucceeded: false,
    emailAttempted: false,
    emailStatus: "not_attempted",
    redirectStatus: null,
  };
  const parsed = offerDecisionSchema.safeParse(
    Object.fromEntries(formData.entries()),
  );
  if (!parsed.success)
    redirect(portalUrl({ stage: "4", error: "offer_validation" }));
  const access = await prisma.applicationAccessCode.findFirst({
    where: {
      verifiedSessionTokenHash: sha256(session),
      sessionExpiresAt: { gt: new Date() },
      application: { deletedAt: null },
    },
    include: {
      application: { include: { stages: true, offer: true, applicant: true } },
    },
  });
  diagnostics.sessionValid = Boolean(access);
  if (!access) redirect("/track?verified=0");
  const application = access.application;
  const governedOffer = await prisma.hrRecruitmentOffer.findUnique({
    where: { applicationId: application.id },
    include: { activeVersion: true },
  });
  const displayedOfferVersionId = String(formData.get("offerVersionId") ?? "");
  if (governedOffer && (!displayedOfferVersionId || displayedOfferVersionId !== governedOffer.activeVersionId)) {
    redirect(portalUrl({ stage: "4", error: "offer_changed" }));
  }
  if (governedOffer?.status === "DECLINED") {
    const recorded = parsed.data.decision === "decline" && await prisma.hrRecruitmentOfferDecline.findFirst({
      where: { offerId: governedOffer.id, offerVersionId: displayedOfferVersionId, applicantId: application.applicantId },
      select: { id: true },
    });
    if (recorded) redirect(portalUrl({ stage: "4", success: "offer_declined" }));
    redirect(portalUrl({ stage: "4", error: "offer_not_open" }));
  }
  if (governedOffer && ["ISSUED", "ACCEPTED"].includes(governedOffer.status) && governedOffer.activeVersion && application.organizationId) {
    const stage = application.stages.find(item => item.stageOrder === 4);
    if (!stage) redirect(portalUrl({ stage: "4", error: "offer_locked" }));
    const lockOfferSession = async (tx: Prisma.TransactionClient) => {
      await tx.$queryRaw`SELECT "id" FROM "ApplicationAccessCode"
        WHERE "id" = ${access.id} AND "applicationId" = ${application.id} FOR SHARE`;
      const currentAccess = await tx.applicationAccessCode.findFirst({ where: {
        id: access.id, applicationId: application.id, verifiedSessionTokenHash: sha256(session),
        sessionExpiresAt: { gt: new Date() }, application: { deletedAt: null },
      }, select: { id: true } });
      if (!currentAccess) throw new Error("A current candidate session is required.");
    };
    if (parsed.data.decision === "accept") {
      const { acceptOffer: acceptGovernedOffer } = await import("@/lib/hr/recruitment/offers");
      const { withOfferAcceptanceRetry } = await import("@/lib/hr/recruitment/acceptance-retry");
      try {
      await withOfferAcceptanceRetry(() => prisma.$transaction(async (tx) => {
        if (governedOffer.status === "ISSUED") {
          await lockCandidateStage(tx, { applicationId: application.id, stageId: stage.id, stageOrder: 4, session });
        }
        await lockOfferSession(tx);
        return acceptGovernedOffer(tx, {
          organizationId: application.organizationId!,
          offerId: governedOffer.id,
          applicantId: application.applicantId,
          offerVersionId: displayedOfferVersionId,
          method: "SECURE_CANDIDATE_PORTAL",
          evidence: { sessionVerified: true, confirmation: true },
        });
      }, { isolationLevel: "Serializable" }));
      } catch {
        redirect(portalUrl({ stage: "4", error: "offer_decision_failed" }));
      }
      redirect(portalUrl({ success: "offer_accepted" }));
    }
    if (governedOffer.status === "ACCEPTED") redirect(portalUrl({ stage: "4", error: "offer_not_open" }));
    let declined = false;
    try {
      declined = await prisma.$transaction(async (tx) => {
      await lockCandidateStage(tx, { applicationId: application.id, stageId: stage.id, stageOrder: 4, session });
      await lockOfferSession(tx);
      const changed = await tx.hrRecruitmentOffer.updateMany({
        where: { id: governedOffer.id, organizationId: application.organizationId!, status: "ISSUED", activeVersionId: displayedOfferVersionId, version: governedOffer.version,
          activeVersion: { expiresAt: { gt: new Date() } } },
        data: { status: "DECLINED", version: { increment: 1 } },
      });
      if (changed.count !== 1) return false;
      await tx.hrRecruitmentOfferDecline.upsert({
        where: { offerId: governedOffer.id },
        update: {},
        create: {
          offerId: governedOffer.id,
          offerVersionId: displayedOfferVersionId,
          applicantId: application.applicantId,
          reason: parsed.data.candidateDecisionNote || null,
        },
      });
      await tx.jobApplication.update({
        where: { id: application.id },
        data: { recruitmentStatus: "OFFER_DECLINED", version: { increment: 1 } },
      });
      await enqueueHrEmail(tx, {
        organizationId: application.organizationId!,
        recipient: application.applicant.email,
        template: "hr-offer-declined",
        subject: "Your offer decision is confirmed",
        payload: { offerId: governedOffer.id, recipientName: application.applicant.fullName, href: `/track?applicationId=${encodeURIComponent(application.applicationId)}&email=${encodeURIComponent(application.applicant.email)}` },
        idempotencyKey: `offer-declined:${governedOffer.id}:${governedOffer.activeVersionId}`,
      });
      return true;
    });
    } catch {
      redirect(portalUrl({ stage: "4", error: "offer_decision_failed" }));
    }
    if (!declined) redirect(portalUrl({ stage: "4", error: "offer_changed" }));
    redirect(portalUrl({ stage: "4", success: "offer_declined" }));
  }
  const stage4 = application.stages.find((s) => s.stageOrder === 4);
  const offer = application.offer;
  const expired = Boolean(
    offer?.offerExpiryDate && offer.offerExpiryDate.getTime() < Date.now(),
  );
  if (!stage4 || stage4.status === "Locked")
    redirect(portalUrl({ stage: "4", error: "offer_locked" }));
  if (!offer || offer.status !== "Released" || expired)
    redirect(
      portalUrl({
        stage: "4",
        error: expired ? "offer_expired" : "offer_not_open",
      }),
    );
  if (parsed.data.decision === "accept") redirect(portalUrl({ stage: "4", error: "governed_offer_required" }));
  let destination = "";
  try {
    await prisma.$transaction(async (tx) => {
      await lockCandidateStage(tx, { applicationId: application.id, stageId: stage4.id, stageOrder: 4, session });
      const claimed = await tx.offer.updateMany({
        where: { applicationId: application.id, status: "Released", OR: [{ offerExpiryDate: null }, { offerExpiryDate: { gt: new Date() } }] },
        data: {
          status: "Declined",
          candidateDecisionAt: new Date(),
          candidateDecisionNote: parsed.data.candidateDecisionNote || null,
        },
      });
      if (claimed.count !== 1) throw new StageActionError("action_failed", "Offer is no longer open.");
      await tx.hiringStage.update({
        where: { id: stage4.id },
        data: { status: "Rejected" },
      });
      await tx.jobApplication.update({
        where: { id: application.id },
        data: { status: "Rejected", currentStageOrder: 4 },
      });
      await tx.auditLog.create({
        data: {
          applicationId: application.id,
          actorType: "applicant",
          actorRef: "masked-email",
          action: "Candidate declined offer",
          metadata: {
            decisionAccepted: false,
            notePresent: Boolean(parsed.data.candidateDecisionNote),
          },
        },
      });
    });
    diagnostics.dbWriteSucceeded = true;
    diagnostics.redirectStatus = "declined";
    console.info("candidateOfferDecisionDiagnostics", diagnostics);
    destination = portalUrl({
      stage: "4",
      success: "offer_declined",
    });
  } catch (error) {
    diagnostics.errorName =
      error instanceof Error ? error.name : "UnknownError";
    diagnostics.redirectStatus = "error";
    console.info("candidateOfferDecisionDiagnostics", diagnostics);
    if (error instanceof StageActionError)
      redirect(portalUrl({ stage: "4", error: "offer_not_open" }));
    redirect(
      portalUrl({ stage: "4", error: "offer_decision_failed" }),
    );
  }
  redirect(
    destination ||
      portalUrl({ stage: "4", error: "offer_decision_failed" }),
  );
}

export async function submitGovernedDocumentReplacement(formData: FormData) {
  const session = await candidateSessionToken();
  if (candidateUploadsTooLarge(formData)) return { fieldErrors: { replacementFile: CANDIDATE_UPLOAD_MESSAGE } };
  const reviewId = String(formData.get("reviewId") ?? "");
  const file = formData.get("replacementFile");
  if (!reviewId) redirect(portalUrl({ error: "replacement_validation" }));
  if (!(file instanceof File) || !file.size) return { fieldErrors: { replacementFile: "Choose a replacement document." } };
  const fileError = validateOnboardingDocumentFile(file);
  if (fileError) return { fieldErrors: { replacementFile: fileError } };
  const access = await prisma.applicationAccessCode.findFirst({
    where: {
      verifiedSessionTokenHash: sha256(session),
      sessionExpiresAt: { gt: new Date() },
      application: { deletedAt: null },
    },
    include: { application: true },
  });
  if (!access) redirect("/track?verified=0");
  const verificationOrganizationId = access.application.organizationId;
  if (!verificationOrganizationId) redirect(portalUrl({ error: "replacement_not_open" }));
  const review = await prisma.hrRecruitmentDocumentReview.findFirst({
    where: {
      id: reviewId,
      status: "REPLACEMENT_REQUESTED",
      handover: { applicationId: access.application.id, organizationId: verificationOrganizationId },
    },
  });
  if (!review) redirect(portalUrl({ error: "replacement_not_open" }));
  const previous = await prisma.uploadedDocument.findFirstOrThrow({
    where: { id: review.uploadedDocumentId, applicationId: access.application.id },
    include: { applicantDocuments: { include: { submission: { select: { stageId: true } } } } },
  });
  if (previous.kind.startsWith("Stage 2 ")) {
    const identityFileError = validateIdentityDocumentFile(file, "Choose a valid identity document.");
    if (identityFileError) return { fieldErrors: { replacementFile: identityFileError } };
  }
  let saved: Awaited<ReturnType<typeof savePrivateUpload>> | undefined;
  try {
    const stored = await savePrivateUpload(file, access.application.applicationId);
    saved = stored;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "JobApplication" WHERE id = ${access.application.id} FOR UPDATE`;
      const liveAccess = await tx.applicationAccessCode.findFirst({ where: {
        applicationId: access.application.id, verifiedSessionTokenHash: sha256(session),
        sessionExpiresAt: { gt: new Date() }, application: { deletedAt: null },
      } });
      if (!liveAccess) throw new CandidateEvidenceBlocked("Your secure session expired. Sign in again and resubmit the document.");
      const replacement = await tx.uploadedDocument.create({
        data: {
          applicationId: access.application.id,
          kind: previous.kind,
          fileName: file.name,
          mimeType: file.type,
          sizeBytes: file.size,
          ...applicantUploadMetadata(stored),
        },
      });
      const priorLink = previous.applicantDocuments[0];
      const linkedStage = priorLink ? await tx.hiringStage.findFirst({ where: { id: priorLink.submission.stageId, applicationId: access.application.id } }) :
        await tx.hiringStage.findFirst({ where: { applicationId: access.application.id, stageOrder: previous.kind.startsWith("Stage 2 ") ? 2 : 6 } });
      const currentSubmission = linkedStage ? await tx.stageSubmission.findFirst({ where: { stageId: linkedStage.id }, orderBy: [{ version: "desc" }, { createdAt: "desc" }] }) : null;
      if (!currentSubmission) throw new Error("The current recruitment submission for this document is unavailable.");
      await tx.applicantDocument.updateMany({ where: { uploadedDocumentId: previous.id, status: "Submitted" }, data: { status: "Superseded" } });
      await tx.applicantDocument.create({ data: { submissionId: currentSubmission.id, uploadedDocumentId: replacement.id, status: "Submitted" } });
      const claimed = await tx.hrRecruitmentDocumentReview.updateMany({
        where: { id: review.id, status: "REPLACEMENT_REQUESTED", replacedById: null },
        data: { replacedById: replacement.id },
      });
      if (claimed.count !== 1) throw new Error("The replacement request changed while the file was uploading.");
      await invalidateDocumentVerification(tx, {
        organizationId: verificationOrganizationId, handoverId: review.handoverId,
        uploadedDocumentId: review.uploadedDocumentId, documentVersion: review.documentVersion,
      });
      await tx.hrRecruitmentDocumentReview.create({
        data: {
          handoverId: review.handoverId,
          uploadedDocumentId: replacement.id,
          documentVersion: review.documentVersion + 1,
          reviewScope: review.reviewScope,
          status: "PENDING",
        },
      });
      if (previous.kind === "Stage 6 Employment Eligibility Evidence") {
        const definition = await tx.hrRecruitmentRequirementDefinition.findFirst({ where: { organizationId: verificationOrganizationId, key: "RIGHT_TO_WORK" } });
        const requirement = definition && await tx.hrRecruitmentRequirement.findUnique({ where: { handoverId_definitionId: { handoverId: review.handoverId, definitionId: definition.id } } });
        if (requirement && requirement.status !== "VERIFIED") {
          await tx.hrRecruitmentRequirement.updateMany({ where: { id: requirement.id, version: requirement.version }, data: { status: "SUBMITTED", evaluatedAt: new Date(), evaluatedById: null, evidence: { candidateInstructions: "Replacement evidence submitted; awaiting HR review." }, version: { increment: 1 } } });
        }
      }
      await tx.hrAuditEvent.create({
        data: {
          organizationId: access.application.organizationId!,
          entityType: "HrRecruitmentDocumentReview",
          entityId: review.id,
          action: "hr.recruitment.document.replacement_submitted",
          newValues: { replacementDocumentId: replacement.id, priorDocumentId: previous.id },
          reason: "Applicant submitted a replacement document through the verified portal",
          correlationId: randomToken(16),
        },
      });
      if (currentSubmission.stageId) {
        const stage = await tx.hiringStage.findUniqueOrThrow({ where: { id: currentSubmission.stageId }, select: { stageOrder: true } });
        if (stage.stageOrder === 2 || stage.stageOrder === 6) {
          await notifyRecruitmentStageSubmitted(tx, { applicationId: access.application.id, stage: stage.stageOrder, submissionId: currentSubmission.id, eventKey: `replacement:${replacement.id}` });
        }
      }
    });
  } catch (error) {
    if (saved) await deletePrivateUpload(saved.storageKey, saved.provider, saved);
    if (error instanceof PrivateUploadContentError) return { fieldErrors: { replacementFile: "Choose a valid replacement file that matches its extension." } };
    redirect(portalUrl({ error: "replacement_submit_failed" }));
  }
  redirect(portalUrl({ success: "replacement_submitted" }));
}

export async function submitStage5(formData: FormData) {
  const session = await candidateSessionToken();
  if (!session) redirect("/track?verified=0");
  const parsed = stage5CandidateSubmissionSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { fieldErrors: candidateValidationErrors("stage5", formData) };
  const h = await headers();
  const access = await prisma.applicationAccessCode.findFirst({
    where: { verifiedSessionTokenHash: sha256(session), sessionExpiresAt: { gt: new Date() }, application: { deletedAt: null } },
    include: { application: { include: { stages: true, employmentAgreement: { include: { activeRevision: true } } } } },
  });
  if (!access) redirect("/track?verified=0");
  const application = access.application;
  const stage5 = application.stages.find((stage) => stage.stageOrder === 5);
  const agreement = application.employmentAgreement;
  const revisionId = String(formData.get("expectedAgreementRevisionId") ?? "");
  if (!stage5 || !["Available", "In Progress", "Correction Requested"].includes(stage5.status)) redirect(portalUrl({ stage: "5", error: "stage5_not_open" }));
  if (!application.organizationId || !agreement?.activeRevision || revisionId !== agreement.activeRevision.id ||
      !["Released", "Correction Requested"].includes(agreement.status)) redirect(portalUrl({ stage: "5", error: "stage5_not_released" }));
  const organizationId = application.organizationId;
  try {
    await prisma.$transaction(async (tx) => {
      const stage = await lockCandidateStage(tx, { applicationId: application.id, stageId: stage5.id, stageOrder: 5, session });
      const currentAgreement = await tx.employmentAgreement.findUnique({ where: { applicationId: application.id }, include: { activeRevision: true } });
      const revision = currentAgreement?.activeRevision;
      const terms = await requireAgreementOffer(tx, { organizationId, applicationId: application.id });
      if (!currentAgreement || !revision || revision.id !== revisionId ||
          revision.agreementId !== currentAgreement.id || revision.acceptedOfferVersionId !== terms.id ||
          revision.contentDigest !== agreementContentDigest(terms.id, revision) ||
          currentAgreement.status !== agreement.status) throw new Error("Agreement changed.");
      if (currentAgreement.status === "Correction Requested") {
        const request = readAgreementCorrection(stage.metadata);
        const latest = await tx.stageSubmission.findFirst({ where: { stageId: stage.id }, orderBy: { version: "desc" }, select: { id: true } });
        if (!request || request.agreementRevisionId !== revision.id || latest?.id !== request.submissionId ||
            String(formData.get("expectedCorrectionSubmissionId") ?? "") !== request.submissionId) throw new Error("Agreement correction changed.");
      }
      const version = await nextSubmissionVersion(tx, stage5.id);
      const submission = await tx.stageSubmission.create({ data: { stageId: stage5.id, version, agreementRevisionId: revision.id,
        payload: toStage5SubmissionPayload(parsed.data, agreement.id, revision.version), status: "Under Review", submittedAt: new Date() } });
      await tx.electronicSignature.create({ data: { submissionId: submission.id, typedName: parsed.data.signatureName, confirmed: true, ipHash: sha256(h.get("x-forwarded-for") ?? "unknown"), userAgent: (h.get("user-agent") ?? "unknown").slice(0, 500) } });
      await tx.hiringStage.update({ where: { id: stage5.id }, data: { status: "Under Review", submittedAt: new Date() } });
      await tx.employmentAgreement.update({ where: { applicationId: application.id }, data: { status: "Submitted", candidateSubmittedAt: new Date() } });
      await tx.jobApplication.update({ where: { id: application.id }, data: { status: "Agreement Pending", currentStageOrder: 5 } });
      await tx.auditLog.create({ data: { applicationId: application.id, actorType: "applicant", actorRef: "masked-email", action: "Applicant submitted Stage 5 agreement", metadata: { agreementVersion: agreement.version, confirmationsAccepted: true } } });
      await notifyRecruitmentStageSubmitted(tx, { applicationId: application.id, stage: 5, submissionId: submission.id });
    });
  } catch (error) {
    console.info("candidateStage5SubmitDiagnostics", { sessionValid: true, dbWriteSucceeded: false, errorName: error instanceof Error ? error.name : "UnknownError" });
    redirect(portalUrl({ stage: "5", error: "stage5_submit_failed" }));
  }
  redirect(portalUrl({ stage: "5", success: "stage5_submitted" }));
}


export async function submitStage6(formData: FormData) {
  const session = await candidateSessionToken();
  if (candidateUploadsTooLarge(formData)) return { fieldErrors: { additionalDocument: CANDIDATE_UPLOAD_MESSAGE } };
  const parsed = stage6CandidateSchema.safeParse(Object.fromEntries(formData.entries()));
  const fileInputs = [
    ["additionalDocument", "Stage 6 Additional Onboarding Document"],
    ["employmentEligibilityDocument", "Stage 6 Employment Eligibility Evidence"],
  ] as const;
  const uploads = fileInputs.map(([field, kind]) => ({ field, kind, file: formData.get(field) instanceof File ? (formData.get(field) as File) : null })).filter((item) => item.file && item.file.size > 0);
  const invalidUpload = uploads.find((item) => validateOnboardingDocumentFile(item.file));
  if (!parsed.success || invalidUpload) {
    const fieldErrors = candidateValidationErrors("stage6", formData);
    if (invalidUpload) fieldErrors[String(invalidUpload.field)] = validateOnboardingDocumentFile(invalidUpload.file) ?? "Choose a supported file.";
    return { fieldErrors };
  }
  const h = await headers();
  const access = await prisma.applicationAccessCode.findFirst({
    where: { verifiedSessionTokenHash: sha256(session), sessionExpiresAt: { gt: new Date() }, application: { deletedAt: null } },
    include: { application: { include: { stages: true, applicant: true } } },
  });
  if (!access) redirect("/track?verified=0");
  const application = access.application;
  const stage5 = application.stages.find((stage) => stage.stageOrder === 5);
  const stage6 = application.stages.find((stage) => stage.stageOrder === 6);
  if (stage5?.status !== "Approved") redirect(portalUrl({ stage: "6", error: "stage6_stage5_required" }));
  if (!stage6 || !["Available", "In Progress", "Correction Requested"].includes(stage6.status)) redirect(portalUrl({ stage: "6", error: "stage6_not_open" }));
  const eligibilityUpload = uploads.find((item) => item.field === "employmentEligibilityDocument");
  let eligibilityRequirement: { id: string; version: number; status: string; expiresAt: Date | null } | null = null;
  if (eligibilityUpload && application.organizationId) {
    const handover = await prisma.hrRecruitmentHandover.findFirst({ where: { applicationId: application.id, organizationId: application.organizationId } });
    const definition = await prisma.hrRecruitmentRequirementDefinition.findFirst({ where: { organizationId: application.organizationId, key: "RIGHT_TO_WORK", active: true } });
    eligibilityRequirement = handover && definition ? await prisma.hrRecruitmentRequirement.findUnique({
      where: { handoverId_definitionId: { handoverId: handover.id, definitionId: definition.id } },
      select: { id: true, version: true, status: true, expiresAt: true },
    }) : null;
    if (!stage6EligibilityEvidenceMayBeSubmitted(eligibilityRequirement)) {
      return { fieldErrors: { employmentEligibilityDocument: eligibilityRequirement?.status === "VERIFIED"
        ? "Your employment eligibility evidence is already current. Submit the onboarding form without adding another copy."
        : "HR has not requested employment eligibility evidence for this submission. Contact HR if you believe this is needed." } };
    }
  }
  const saved: Array<{ file: File; kind: string } & Awaited<ReturnType<typeof savePrivateUpload>>> = [];
  let createdSubmissionId: string | null = null;
  try {
    for (const item of uploads) {
      const stored = await savePrivateUpload(item.file!, application.id);
      saved.push({ file: item.file!, kind: item.kind, ...stored });
    }
    await prisma.$transaction(async (tx) => {
      await lockCandidateStage(tx, { applicationId: application.id, stageId: stage6.id, stageOrder: 6, session });
      const version = await nextSubmissionVersion(tx, stage6.id);
      const submission = await tx.stageSubmission.create({ data: { stageId: stage6.id, version, payload: toStage6SubmissionPayload(parsed.data), status: "Under Review", submittedAt: new Date() } });
      createdSubmissionId = submission.id;
      for (const item of saved) {
        const uploaded = await tx.uploadedDocument.create({ data: { applicationId: application.id, kind: item.kind, fileName: item.file.name, mimeType: item.file.type || "application/octet-stream", sizeBytes: item.file.size, ...applicantUploadMetadata(item) } });
        await tx.applicantDocument.create({ data: { submissionId: submission.id, uploadedDocumentId: uploaded.id, status: "Submitted" } });
        if (item.kind === "Stage 6 Employment Eligibility Evidence") {
          const handover = await tx.hrRecruitmentHandover.findFirst({ where: { applicationId: application.id, organizationId: application.organizationId ?? undefined } });
          if (!handover || !application.organizationId || !eligibilityRequirement) throw new Stage6SubmissionBlocked("employmentEligibilityDocument", "HR eligibility review is not available. Contact HR before submitting evidence.");
          const requirement = await tx.hrRecruitmentRequirement.findUnique({ where: { handoverId_definitionId: { handoverId: handover.id, definitionId: (await tx.hrRecruitmentRequirementDefinition.findFirstOrThrow({ where: { organizationId: application.organizationId, key: "RIGHT_TO_WORK", active: true }, select: { id: true } })).id } } });
          if (!requirement || requirement.id !== eligibilityRequirement.id || requirement.version !== eligibilityRequirement.version || !stage6EligibilityEvidenceMayBeSubmitted(requirement)) throw new Stage6SubmissionBlocked("employmentEligibilityDocument", "The eligibility request changed. Refresh the portal and follow HR's current instructions.");
          await tx.hrRecruitmentDocumentReview.create({ data: { handoverId: handover.id, uploadedDocumentId: uploaded.id, documentVersion: 1, reviewScope: "HR", status: "PENDING" } });
          const changed = await tx.hrRecruitmentRequirement.updateMany({ where: { id: requirement.id, version: requirement.version }, data: { status: "SUBMITTED", evaluatedAt: new Date(), evaluatedById: null, expiresAt: null, evidence: { candidateInstructions: "Your submitted document is awaiting HR review." }, version: { increment: 1 } } });
          if (changed.count !== 1) throw new Error("The eligibility requirement changed during submission.");
          await tx.hrAuditEvent.create({ data: { organizationId: application.organizationId, entityType: "HrRecruitmentRequirement", entityId: requirement.id, action: "hr.recruitment.requirement.candidate_evidence_submitted", newValues: { status: "SUBMITTED", uploadedDocumentId: uploaded.id }, reason: "Candidate submitted employment eligibility evidence with the Stage 6 onboarding submission.", correlationId: randomToken(16) } });
        }
      }
      await tx.electronicSignature.create({ data: { submissionId: submission.id, typedName: parsed.data.signatureName, confirmed: true, ipHash: sha256(h.get("x-forwarded-for") ?? "unknown"), userAgent: (h.get("user-agent") ?? "unknown").slice(0, 500) } });
      await tx.hiringStage.update({ where: { id: stage6.id }, data: { status: "Under Review", submittedAt: new Date() } });
      await tx.jobApplication.update({ where: { id: application.id }, data: { status: "Onboarding Pending", currentStageOrder: 6 } });
      await tx.auditLog.create({ data: { applicationId: application.id, actorType: "applicant", actorRef: "masked-email", action: "Applicant submitted Stage 6 onboarding", metadata: { documentsUploaded: saved.length, declarationsAccepted: true } } });
      await notifyRecruitmentStageSubmitted(tx, { applicationId: application.id, stage: 6, submissionId: submission.id });
    });
  } catch (error) {
    const committed = createdSubmissionId ? await prisma.stageSubmission.findFirst({ where: { id: createdSubmissionId, stageId: stage6.id }, select: { id: true } }).catch(() => null) : null;
    if (committed) redirect(portalUrl({ stage: "6", success: "stage6_submitted" }));
    const custody = saved.map(item => ({ storageKey: item.storageKey, provider: item.provider, storageBucket: item.storageBucket ?? null,
      storageVersionId: item.storageVersionId ?? null, storageEtag: item.storageEtag ?? null, checksum: item.checksum ?? null, kind: item.kind }));
    const outcome = await cleanupStage6UploadsSafely({ uploads: custody, originalError: error,
      hasCommittedReference: async item => Boolean(await prisma.uploadedDocument.findFirst({ where: { storageKey: item.storageKey, provider: item.provider, ...(item.storageVersionId ? { storageVersionId: item.storageVersionId } : {}) }, select: { id: true } })),
      deleteUpload: async item => deletePrivateUpload(item.storageKey, item.provider, item),
      recordOutcome: async cleanup => { await prisma.auditLog.create({ data: { applicationId: application.id, actorType: "system", action: "Stage 6 upload failure cleanup", metadata: { ...cleanup, errorName: cleanup.originalErrorName } } }); },
      onAuditFailure: auditError => console.error("candidateStage6CleanupAuditFailure", { errorName: auditError instanceof Error ? auditError.name : "UnknownError" }),
    });
    console.info("candidateStage6SubmitDiagnostics", { sessionValid: true, originalErrorName: outcome.originalErrorName, cleanupAttempted: outcome.attempted, cleanupDeleted: outcome.deleted, cleanupPreservedReferenced: outcome.preservedReferenced, cleanupReferenceCheckFailed: outcome.referenceCheckFailed, cleanupDeletionFailed: outcome.deletionFailed });
    if (error instanceof PrivateUploadContentError) return { fieldErrors: { additionalDocument: "Choose a supported onboarding document that passes the private file security checks." } };
    if (error instanceof Stage6SubmissionBlocked) return { fieldErrors: { [error.field]: error.message } };
    return { fieldErrors: { _form: "We could not save your onboarding submission. Your form is still here. Retry once; if it happens again, contact HR and tell them the submission was not confirmed." } };
  }
  redirect(portalUrl({ stage: "6", success: "stage6_submitted" }));
}

/** Adds a current Stage 2 identity document to the existing Stage 2 submission
 * for candidates who have progressed beyond Stage 2. No stage or approval is rewritten. */
export async function submitHistoricalIdentityEvidence(formData: FormData) {
  const { currentStage2IdentityVerification } = await import("@/lib/hr/recruitment/stage2-identity");
  const session = await candidateSessionToken();
  if (!session) redirect("/track?verified=0");
  if (candidateUploadsTooLarge(formData)) return { fieldErrors: { identityDocument: CANDIDATE_UPLOAD_MESSAGE } };
  const file = formData.get("identityDocument");
  if (!(file instanceof File) || !file.size) return { fieldErrors: { identityDocument: "Choose a current identity document." } };
  const error = validateIdentityDocumentFile(file, "Choose a valid identity document.");
  if (error) return { fieldErrors: { identityDocument: error } };
  const access = await prisma.applicationAccessCode.findFirst({
    where: { verifiedSessionTokenHash: sha256(session), sessionExpiresAt: { gt: new Date() }, application: { deletedAt: null } },
    include: { application: { include: { stages: true } } },
  });
  if (!access) redirect("/track?verified=0");
  const app = access.application;
  const stage2 = app.stages.find((stage) => stage.stageOrder === 2);
  const stage1 = app.stages.find((stage) => stage.stageOrder === 1);
  if (!app.organizationId || !stage2 || stage1?.status !== "Approved" || ![6, 7, 8].includes(app.currentStageOrder) ||
      ["Hired", "Rejected", "Withdrawn"].includes(app.status) || ["HIRED", "REJECTED", "WITHDRAWN"].includes(app.recruitmentStatus ?? "")) {
    redirect(portalUrl({ stage: "2", error: "identity_recovery_unavailable" }));
  }
  let saved: Awaited<ReturnType<typeof savePrivateUpload>> | undefined;
  try {
    saved = await savePrivateUpload(file, app.applicationId);
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "JobApplication" WHERE id = ${app.id} AND "organizationId" = ${app.organizationId} FOR UPDATE`;
      const liveAccess = await tx.applicationAccessCode.findFirst({ where: { applicationId: app.id, verifiedSessionTokenHash: sha256(session), sessionExpiresAt: { gt: new Date() }, application: { deletedAt: null } } });
      if (!liveAccess) throw new CandidateEvidenceBlocked("Your secure session expired. Sign in again and resubmit the document.");
      const liveApp = await tx.jobApplication.findFirstOrThrow({ where: { id: app.id, organizationId: app.organizationId, deletedAt: null, currentStageOrder: { in: [6, 7, 8] } }, include: { stages: { where: { stageOrder: { in: [1, 2] } } } } });
      if (["Hired", "Rejected", "Withdrawn"].includes(liveApp.status) || ["HIRED", "REJECTED", "WITHDRAWN"].includes(liveApp.recruitmentStatus ?? "") || liveApp.stages.find((stage) => stage.stageOrder === 1)?.status !== "Approved") throw new CandidateEvidenceBlocked("Identity recovery is no longer available for this application. Contact HR to reconcile the record.");
      const latest = await tx.stageSubmission.findFirst({ where: { stageId: stage2.id }, orderBy: [{ version: "desc" }, { createdAt: "desc" }], include: { documents: true } });
      if (!latest || !liveApp.stages.some((stage) => stage.id === stage2.id)) throw new CandidateEvidenceBlocked("The current Stage 2 record is unavailable. Contact HR to reconcile the record.");
      const identity = await currentStage2IdentityVerification(tx, { organizationId: app.organizationId!, applicationId: app.id }, { checkAvailability: true });
      if (identity.stageSubmissionId !== latest.id) throw new CandidateEvidenceBlocked("The current Stage 2 submission changed. Reload and contact HR if correction is still needed.");
      if (identity.status === "VERIFIED") throw new CandidateEvidenceBlocked("Current Stage 2 identity verification is already valid. Contact HR if you believe it needs correction.");
      await tx.applicantDocument.updateMany({ where: { submissionId: latest.id, status: "Submitted", uploadedDocument: { kind: "Stage 2 Primary ID Document" } }, data: { status: "Superseded" } });
      const uploaded = await tx.uploadedDocument.create({ data: { applicationId: app.id, kind: "Stage 2 Primary ID Document", fileName: file.name, mimeType: file.type || "application/octet-stream", sizeBytes: file.size, ...applicantUploadMetadata(saved!) } });
      await tx.applicantDocument.create({ data: { submissionId: latest.id, uploadedDocumentId: uploaded.id, status: "Submitted" } });
      await tx.auditLog.create({ data: { applicationId: app.id, actorType: "applicant", actorRef: "masked-email", action: "Applicant submitted historical Stage 2 identity evidence", metadata: { submissionId: latest.id, documentKind: "Stage 2 Primary ID Document" } } });
      await tx.hrAuditEvent.create({ data: { organizationId: app.organizationId!, entityType: "JobApplication", entityId: app.id, action: "hr.recruitment.stage2_identity_evidence_submitted_by_candidate", newValues: { stageSubmissionId: latest.id, documentKind: "Stage 2 Primary ID Document" }, reason: "Candidate submitted a current Stage 2 identity document through the authenticated portal for historical verification review.", correlationId: randomToken(16) } });
      await notifyRecruitmentStageSubmitted(tx, { applicationId: app.id, stage: 2, submissionId: latest.id, eventKey: `identity-evidence:${latest.id}` });
    }, { isolationLevel: "Serializable" });
  } catch (cause) {
    if (saved) await deletePrivateUpload(saved.storageKey, saved.provider, saved);
    console.info("candidateHistoricalIdentityEvidenceFailure", { errorName: cause instanceof Error ? cause.name : "UnknownError" });
    return { fieldErrors: { identityDocument: cause instanceof CandidateEvidenceBlocked ? cause.message : "The identity document could not be submitted. Refresh and contact HR if the problem continues." } };
  }
  redirect(portalUrl({ stage: "2", success: "identity_evidence_submitted" }));
}

/** Adds employment eligibility evidence to the latest Stage 6 submission while
 * preserving the candidate's completed stage and approval history. */
export async function submitHistoricalEligibilityEvidence(formData: FormData) {
  const session = await candidateSessionToken();
  if (!session) redirect("/track?verified=0");
  if (candidateUploadsTooLarge(formData)) return { fieldErrors: { eligibilityDocument: CANDIDATE_UPLOAD_MESSAGE } };
  const file = formData.get("eligibilityDocument");
  if (!(file instanceof File) || !file.size) return { fieldErrors: { eligibilityDocument: "Choose the evidence HR requested." } };
  const error = validateOnboardingDocumentFile(file);
  if (error) return { fieldErrors: { eligibilityDocument: error } };
  const access = await prisma.applicationAccessCode.findFirst({ where: { verifiedSessionTokenHash: sha256(session), sessionExpiresAt: { gt: new Date() }, application: { deletedAt: null } }, include: { application: { include: { stages: true } } } });
  if (!access) redirect("/track?verified=0");
  const app = access.application;
  const stage5 = app.stages.find((stage) => stage.stageOrder === 5);
  const stage6 = app.stages.find((stage) => stage.stageOrder === 6);
  if (!app.organizationId || stage5?.status !== "Approved" || !stage6 || ![6, 7, 8].includes(app.currentStageOrder) || ["Hired", "Rejected", "Withdrawn"].includes(app.status) || ["HIRED", "REJECTED", "WITHDRAWN"].includes(app.recruitmentStatus ?? "")) redirect(portalUrl({ stage: "6", error: "eligibility_recovery_unavailable" }));
  const handover = await prisma.hrRecruitmentHandover.findFirst({ where: { applicationId: app.id, organizationId: app.organizationId }, include: { requirements: true } });
  const definition = await prisma.hrRecruitmentRequirementDefinition.findFirst({ where: { organizationId: app.organizationId, key: "RIGHT_TO_WORK", active: true } });
  const requirement = handover && definition ? handover.requirements.find((item) => item.definitionId === definition.id) : undefined;
  if (!handover || !requirement) redirect(portalUrl({ stage: "6", error: "eligibility_recovery_unavailable" }));
  const requirementExpired = requirement.status === "VERIFIED" && Boolean(requirement.expiresAt && requirement.expiresAt <= new Date());
  if (requirement.status === "VERIFIED" && !requirementExpired) redirect(portalUrl({ stage: "6", error: "eligibility_recovery_not_requested" }));
  if (!(requirement.status === "PENDING_SUBMISSION" || requirement.status === "REJECTED" || requirementExpired)) redirect(portalUrl({ stage: "6", error: "eligibility_recovery_not_requested" }));
  let saved: Awaited<ReturnType<typeof savePrivateUpload>> | undefined;
  try {
    saved = await savePrivateUpload(file, app.applicationId);
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "JobApplication" WHERE id = ${app.id} AND "organizationId" = ${app.organizationId} FOR UPDATE`;
      const liveAccess = await tx.applicationAccessCode.findFirst({ where: { applicationId: app.id, verifiedSessionTokenHash: sha256(session), sessionExpiresAt: { gt: new Date() }, application: { deletedAt: null } } });
      if (!liveAccess) throw new CandidateEvidenceBlocked("Your secure session expired. Sign in again and resubmit the evidence.");
      const liveApp = await tx.jobApplication.findFirstOrThrow({ where: { id: app.id, organizationId: app.organizationId, deletedAt: null, currentStageOrder: { in: [6, 7, 8] }, stages: { some: { stageOrder: 5, status: "Approved" } } } });
      if (["Hired", "Rejected", "Withdrawn"].includes(liveApp.status) || ["HIRED", "REJECTED", "WITHDRAWN"].includes(liveApp.recruitmentStatus ?? "")) throw new CandidateEvidenceBlocked("Eligibility recovery is no longer available for this application.");
      const latest = await tx.stageSubmission.findFirst({ where: { stageId: stage6.id }, orderBy: [{ version: "desc" }, { createdAt: "desc" }] });
      if (!latest || liveApp.currentStageOrder < 6) throw new CandidateEvidenceBlocked("The current onboarding submission is unavailable. Contact HR to reconcile the record.");
      const currentRequirement = await tx.hrRecruitmentRequirement.findFirst({ where: { id: requirement.id, handoverId: handover.id, version: requirement.version } });
      const currentRequirementExpired = currentRequirement?.status === "VERIFIED" && Boolean(currentRequirement.expiresAt && currentRequirement.expiresAt <= new Date());
      if (!currentRequirement || !(currentRequirement.status === "PENDING_SUBMISSION" || currentRequirement.status === "REJECTED" || currentRequirementExpired)) throw new CandidateEvidenceBlocked("HR must request evidence or correct an expired requirement before a new version can be submitted.");
      const previousReviews = await tx.hrRecruitmentDocumentReview.findMany({ where: { handoverId: handover.id, reviewScope: "HR", status: "REPLACEMENT_REQUESTED", replacedById: null } });
      if (previousReviews.length) throw new CandidateEvidenceBlocked("Use the replacement form attached to HR's document correction request.");
      const uploaded = await tx.uploadedDocument.create({ data: { applicationId: app.id, kind: "Stage 6 Employment Eligibility Evidence", fileName: file.name, mimeType: file.type || "application/octet-stream", sizeBytes: file.size, ...applicantUploadMetadata(saved!) } });
      await tx.applicantDocument.create({ data: { submissionId: latest.id, uploadedDocumentId: uploaded.id, status: "Submitted" } });
      await tx.hrRecruitmentDocumentReview.create({ data: { handoverId: handover.id, uploadedDocumentId: uploaded.id, documentVersion: 1, reviewScope: "HR", status: "PENDING" } });
      const updated = await tx.hrRecruitmentRequirement.updateMany({ where: { id: requirement.id, version: requirement.version }, data: { status: "SUBMITTED", evaluatedAt: new Date(), evaluatedById: null, expiresAt: null, evidence: { candidateInstructions: "Evidence submitted; awaiting HR review." }, version: { increment: 1 } } });
      if (updated.count !== 1) throw new Error("The eligibility request changed. Reload the portal and try again.");
      await tx.auditLog.create({ data: { applicationId: app.id, actorType: "applicant", actorRef: "masked-email", action: "Applicant submitted historical employment eligibility evidence", metadata: { stageSubmissionId: latest.id, handoverId: handover.id } } });
      await tx.hrAuditEvent.create({ data: { organizationId: app.organizationId!, entityType: "HrRecruitmentRequirement", entityId: requirement.id, action: "hr.recruitment.requirement.candidate_evidence_submitted", newValues: { status: "SUBMITTED", uploadedDocumentId: uploaded.id }, reason: "Candidate submitted case-specific employment eligibility evidence through the authenticated portal for HR review.", correlationId: randomToken(16) } });
      await notifyRecruitmentStageSubmitted(tx, { applicationId: app.id, stage: 6, submissionId: latest.id, eventKey: `eligibility-evidence:${uploaded.id}` });
    }, { isolationLevel: "Serializable" });
  } catch (cause) {
    if (saved) await deletePrivateUpload(saved.storageKey, saved.provider, saved);
    console.info("candidateHistoricalEligibilityEvidenceFailure", { errorName: cause instanceof Error ? cause.name : "UnknownError" });
    return { fieldErrors: { eligibilityDocument: cause instanceof CandidateEvidenceBlocked ? cause.message : "The evidence could not be submitted. Refresh and contact HR if the problem continues." } };
  }
  redirect(portalUrl({ stage: "6", success: "eligibility_evidence_submitted" }));
}


export async function submitStage7(formData: FormData) {
  const session = await candidateSessionToken();
  const parsed = stage7CandidateSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { fieldErrors: candidateValidationErrors("stage7", formData) };
  const h = await headers();
  const access = await prisma.applicationAccessCode.findFirst({
    where: { verifiedSessionTokenHash: sha256(session), sessionExpiresAt: { gt: new Date() }, application: { deletedAt: null } },
    include: { application: { include: { stages: true, applicant: true } } },
  });
  if (!access) redirect("/track?verified=0");
  const application = access.application;
  const stage6 = application.stages.find((stage) => stage.stageOrder === 6);
  const stage7 = application.stages.find((stage) => stage.stageOrder === 7);
  if (stage6?.status !== "Approved") redirect(portalUrl({ stage: "7", error: "stage7_stage6_required" }));
  if (!stage7 || !["Available", "In Progress", "Correction Requested"].includes(stage7.status)) redirect(portalUrl({ stage: "7", error: "stage7_not_open" }));
  try {
    await prisma.$transaction(async (tx) => {
      await lockCandidateStage(tx, { applicationId: application.id, stageId: stage7.id, stageOrder: 7, session });
      const version = await nextSubmissionVersion(tx, stage7.id);
      const submission = await tx.stageSubmission.create({ data: { stageId: stage7.id, version, payload: toStage7SubmissionPayload(parsed.data), status: "Under Review", submittedAt: new Date() } });
      await tx.electronicSignature.create({ data: { submissionId: submission.id, typedName: parsed.data.signatureName, confirmed: true, ipHash: sha256(h.get("x-forwarded-for") ?? "unknown"), userAgent: (h.get("user-agent") ?? "unknown").slice(0, 500) } });
      await tx.hiringStage.update({ where: { id: stage7.id }, data: { status: "Under Review", submittedAt: new Date() } });
      await tx.jobApplication.update({ where: { id: application.id }, data: { status: "Final Review", currentStageOrder: 7 } });
      await tx.auditLog.create({ data: { applicationId: application.id, actorType: "applicant", actorRef: "masked-email", action: "Applicant submitted Stage 7 acknowledgements", metadata: { acknowledgementVersion: 1, allRequiredAcknowledgements: true, candidateNotePresent: Boolean(parsed.data.candidateNote) } } });
      await notifyRecruitmentStageSubmitted(tx, { applicationId: application.id, stage: 7, submissionId: submission.id });
    });
  } catch (error) {
    console.info("candidateStage7SubmitDiagnostics", { sessionValid: true, dbWriteSucceeded: false, errorName: error instanceof Error ? error.name : "UnknownError" });
    redirect(portalUrl({ stage: "7", error: "stage7_submit_failed" }));
  }
  redirect(portalUrl({ stage: "7", success: "stage7_submitted" }));
}

export async function signOutCandidate() {
  const token = await candidateSessionToken();
  if (token) await prisma.applicationAccessCode.updateMany({ where: { verifiedSessionTokenHash: sha256(token) }, data: { sessionExpiresAt: new Date(0) } });
  await clearCandidateSession();
  redirect('/track');
}
