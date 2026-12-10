'use server';
import { nextRecruitmentPublicNumber } from "@/lib/hr/recruitment/public-number";
import { PrivateUploadContentError } from "@/lib/private-upload-validation";
import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { initialApplicationSchema, toStage1SubmissionPayload } from '@/lib/hiring';
import { stage1ApplicantFieldNames } from '@/lib/stage1-fields';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { LOCAL_PRIVATE_PROVIDER, PrivateUploadStorageConfigurationError, deletePrivateUpload, savePrivateUpload, selectedStorageProvider, validateCvFile } from '@/lib/storage';
import { sha256 } from '@/lib/security';
import { createApplicationWithRetry, createStageRows } from '@/lib/workflow';
import { checkRateLimit } from '@/lib/rate-limit';
import { publicVacancyAvailability, requireVacancyIntake, VacancyIntakeUnavailableError } from '@/lib/hr/recruitment/vacancy-intake';
import { appendHrAudit } from '@/lib/hr/audit';
import { enqueueHrEmail } from '@/lib/hr/notifications/outbox';
import { candidateIntakeSessionToken, setCandidateIntakeSession } from '@/lib/candidate-intake-session';
import { lockVerifiedCandidateIntake, readVerifiedCandidateIntake, redeemCandidateIntakeClaim } from '@/lib/hr/recruitment/candidate-intake-identity';
import { applicantIdentityFilter } from '@/lib/hr/recruitment/applicant-identity';
import { sendAndRecordEmail } from '@/lib/email';
import { applicationReceivedEmail } from '@/lib/email-templates';
import type { Stage1Field, Stage1FormState } from './form-state';

function valueOf(formData: FormData, key: string) { const value = formData.get(key); return typeof value === 'string' ? value : ''; }
function preserveValues(formData: FormData) { return stage1ApplicantFieldNames.reduce<Record<string,string>>((acc, key) => { acc[key] = valueOf(formData, key); return acc; }, {}); }
function formatFieldErrors(formData: FormData, fileError: string | null) { const parsed = initialApplicationSchema.safeParse(Object.fromEntries(formData)); const fieldErrors: Partial<Record<Stage1Field,string>> = {}; if (!parsed.success) for (const issue of parsed.error.issues) { const field = issue.path[0] as Stage1Field | undefined; if (field && !fieldErrors[field]) fieldErrors[field] = issue.message; } if (fileError) fieldErrors.cv = fileError; return { parsed, fieldErrors }; }

export async function redeemCandidateAccessKey(formData: FormData) {
  const vacancySlug = valueOf(formData, 'vacancySlug').slice(0, 200);
  const failed = `/apply?vacancy=${encodeURIComponent(vacancySlug)}&proof=unavailable`;
  const h = await headers();
  const limited = await checkRateLimit({ scope: 'candidate-intake-proof', key: sha256(h.get('x-forwarded-for') ?? 'unknown'),
    limit: 8, windowMs: 15 * 60 * 1000 });
  if (!limited.allowed) redirect(failed);
  try {
    const vacancy = await prisma.hrVacancy.findFirst({ where: { publicSlug: vacancySlug, organization: { slug: 'zentric-analytics' } } });
    if (!vacancy || !(await publicVacancyAvailability(prisma, vacancy, new Date())).available) throw new VacancyIntakeUnavailableError();
    const token = await prisma.$transaction(tx =>
      redeemCandidateIntakeClaim(tx, valueOf(formData, 'accessKey').trim(), vacancy.organizationId, new Date(), vacancy.id));
    await setCandidateIntakeSession(token);
  } catch {
    redirect(failed);
  }
  redirect(`/apply?vacancy=${encodeURIComponent(vacancySlug)}`);
}

export async function submitStage1Application(_previousState: Stage1FormState, formData: FormData): Promise<Stage1FormState> {
  const h = await headers();
  const ipHash = sha256(h.get('x-forwarded-for') ?? 'unknown');
  const limited = await checkRateLimit({ scope: 'stage1-submit', key: ipHash, limit: 5, windowMs: 60 * 60 * 1000 });
  if (!limited.allowed) return { ok: false, message: 'We could not process this request right now. Please try again later.', values: preserveValues(formData), fieldErrors: {} };

  const fileValue = formData.get('cv');
  const file = fileValue instanceof File ? fileValue : null;
  const fileError = validateCvFile(file);
  const { parsed, fieldErrors } = formatFieldErrors(formData, fileError);
  if (!parsed.success || fileError || !file) return { ok: false, message: 'Please correct the highlighted fields.', values: preserveValues(formData), fieldErrors };

  const data = toStage1SubmissionPayload(parsed.data);
  const vacancySlug = valueOf(formData, 'vacancySlug');
  const submissionKey = valueOf(formData, 'submissionKey');
  const unavailable: Stage1FormState = { ok: false, message: 'Applications cannot be accepted for this vacancy. You may check the advertised vacancies or track an existing application.', values: preserveValues(formData), fieldErrors: {} };
  if (!vacancySlug || !/^[a-zA-Z0-9-]{16,160}$/.test(submissionKey)) return unavailable;
  const vacancyRecord = await prisma.hrVacancy.findFirst({ where: { publicSlug: vacancySlug, organization: { slug: 'zentric-analytics' } } });
  if (!vacancyRecord || !(await publicVacancyAvailability(prisma, vacancyRecord, new Date())).available) return unavailable;
  const organizationId = vacancyRecord.organizationId;
  const email = data.email.trim().toLowerCase();
  const priorWhere = { submissionKey, organizationId, vacancyId: vacancyRecord.id };
  const previous = await prisma.jobApplication.findFirst({ where: priorWhere, include: { applicant: { select: { email: true } } } });
  if (previous) {
    if (previous.applicant.email.trim().toLowerCase() !== email) return unavailable;
    redirect(`/apply?submitted=${encodeURIComponent(previous.applicationReference ?? previous.applicationId)}`);
  }

  const savedUploads: Awaited<ReturnType<typeof savePrivateUpload>>[] = [];
  let committedStorageKey: string | null = null;
  let metadataCommitted = false;
  let submittedApplicationId = '';
  let persistedApplicationId = '';
  try {
    const result = await createApplicationWithRetry(async applicationPublicId => {
      const upload = await savePrivateUpload(file, applicationPublicId);
      savedUploads.push(upload);
      return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        // The vacancy lock guards concurrent capacity, reviewer and status changes.
        const { vacancy, reviewer } = await requireVacancyIntake(tx, vacancyRecord.id, organizationId);
        const replay = await tx.jobApplication.findFirst({ where: priorWhere, include: { applicant: { select: { email: true } } } });
        if (replay) {
          if (replay.applicant.email.trim().toLowerCase() !== email) throw new VacancyIntakeUnavailableError();
          return { application: replay, storageKey: null, replay: true };
        }
        let applicant = await tx.applicant.findFirst({
          where: applicantIdentityFilter({ organizationId, normalizedEmail: email }), orderBy: { createdAt: 'asc' },
        });
        if (!applicant) {
          const applicantNumber = await nextRecruitmentPublicNumber(tx, 'APPLICANT');
          applicant = await tx.applicant.create({ data: {
            organizationId, applicantNumber, normalizedEmail: email, normalizedPhone: data.phoneE164,
            fullName: data.fullName, firstName: data.firstName, middleInitial: data.middleInitial || null,
            lastName: data.lastName, email, phone: data.phoneE164, phoneCountryIso: data.phoneCountryIso,
            phoneCountryName: data.phoneCountryName, phoneDialCode: data.phoneDialCode,
            phoneNationalNumber: data.phoneNational, phoneE164: data.phoneE164, location: data.location,
          } });
        }
        const applicationReference = await nextRecruitmentPublicNumber(tx, 'APPLICATION');
        const application = await tx.jobApplication.create({ data: {
          organizationId, vacancyId: vacancy.id, applicationId: applicationPublicId,
          applicationReference, submissionKey, applicantId: applicant.id,
          roleAppliedFor: vacancy.title, workModePreference: data.workMode,
          experienceLevel: data.experienceLevel, skills: data.skills, portfolioUrl: data.portfolioUrl || null,
          message: data.message, privacyConsent: true, status: 'Pending Review',
          recruitmentStatus: 'PENDING_REVIEW', assignedHiringTeamId: vacancy.hiringTeamId,
          applicationOwnerId: reviewer.id, currentStageOrder: 1,
        } });
        await createStageRows(application.id, tx);
        const stage1 = await tx.hiringStage.findFirstOrThrow({ where: { applicationId: application.id, stageOrder: 1 } });
        await tx.hiringStage.update({ where: { id: stage1.id }, data: { submittedAt: new Date(), status: 'Under Review' } });
        const submission = await tx.stageSubmission.create({ data: {
          stageId: stage1.id, version: 1, status: 'Under Review', payload: data, submittedAt: new Date(),
        } });
        const doc = await tx.uploadedDocument.create({ data: {
          applicationId: application.id, kind: 'Stage 1 CV', fileName: file.name,
          mimeType: file.type || 'application/octet-stream', sizeBytes: file.size, ...upload, restricted: true,
        } });
        await tx.applicantDocument.create({ data: { submissionId: submission.id, uploadedDocumentId: doc.id } });
        await tx.electronicSignature.create({ data: {
          submissionId: submission.id, typedName: data.signatureName, confirmed: true, ipHash, userAgent: h.get('user-agent'),
        } });
        await tx.auditLog.create({ data: { applicationId: application.id,
          actorType: 'applicant', actorRef: 'masked-email', action: 'Application submitted',
          metadata: { applicationId: applicationPublicId },
        } });
        await tx.hrApplicationStageHistory.create({ data: { organizationId,
          applicationId: application.id, newState: 'PENDING_REVIEW', actorType: 'APPLICANT',
          reason: 'Application submitted', source: 'PUBLIC_PORTAL', correlationId: submissionKey,
        } });
        await tx.hrApplicationReviewTask.create({ data: {
          organizationId, applicationId: application.id, hiringTeamId: vacancy.hiringTeamId,
          ownerUserId: reviewer.id, idempotencyKey: `application-review:${application.id}`,
        } });
        await appendHrAudit(tx, { organizationId, entityType: 'JobApplication',
          entityId: application.id, action: 'hr.recruitment.application.submitted',
          newValues: { applicationReference, vacancyNumber: vacancy.vacancyNumber, status: 'PENDING_REVIEW',
            reviewerId: reviewer.id, reviewRoute: reviewer.route },
          reason: 'Applicant submitted an application', correlationId: submissionKey,
        });
        await enqueueHrEmail(tx, { organizationId, recipient: reviewer.email,
          template: 'hr-new-application', subject: 'A new application is ready for review',
          payload: { applicationReference, vacancyNumber: vacancy.vacancyNumber, href: `/hr/recruitment/${application.id}` },
          idempotencyKey: `new-application:${application.id}:${reviewer.id}`,
        });
        return { application, storageKey: upload.storageKey, replay: false };
      });
    });
    metadataCommitted = true;
    committedStorageKey = result.storageKey;
    persistedApplicationId = result.application.id;
    submittedApplicationId = result.application.applicationReference ?? result.application.applicationId;
    if (!result.replay) {
      // A committed application is successful even if email delivery fails or is held.
      const receiptEmail = applicationReceivedEmail({ applicationId: submittedApplicationId, candidateName: data.fullName });
      try {
        await sendAndRecordEmail({ applicationId: persistedApplicationId, to: email, template: 'application-received', ...receiptEmail });
      } catch {
        console.error('Application receipt notification requires reconciliation', { applicationId: persistedApplicationId });
      }
    }
  } catch (error) {
    if (error instanceof VacancyIntakeUnavailableError || (error as { code?: string })?.code === 'P2002') return unavailable;
    if (error instanceof PrivateUploadContentError) return { ok: false, message: 'Please select a valid document and submit again.', values: preserveValues(formData), fieldErrors: { cv: error.message } };
    if (error instanceof PrivateUploadStorageConfigurationError) {
      const provider = selectedStorageProvider();
      console.error('applicationUploadStorageRejected', { reason: 'PRIVATE_UPLOAD_ROOT missing', provider,
        environment: { nodeEnv: process.env.NODE_ENV, vercelEnv: process.env.VERCEL_ENV, appEnv: process.env.APP_ENV },
        outcome: 'upload rejected before DB metadata creation',
      });
      return { ok: false, message: provider === LOCAL_PRIVATE_PROVIDER
        ? 'Application upload storage is not configured. Please contact support.'
        : 'Application upload storage is unavailable. Please contact support.', values: preserveValues(formData), fieldErrors: {} };
    }
    throw error;
  } finally {
    // Never delete the upload associated with an application already committed.
    if (!metadataCommitted) {
      // If an unexpected failure occurred after database commit, reconcile before removing evidence.
      const committed = await prisma.jobApplication.findFirst({ where: priorWhere,
        select: { documents: { select: { storageKey: true } } } }).catch(() => null);
      const retained = new Set(committed?.documents.map(d => d.storageKey) ?? []);
      await Promise.allSettled(savedUploads.filter(upload => !retained.has(upload.storageKey))
        .map(upload => deletePrivateUpload(upload.storageKey, upload.provider, upload)));
    } else {
      await Promise.allSettled(savedUploads.filter(upload => upload.storageKey !== committedStorageKey)
        .map(upload => deletePrivateUpload(upload.storageKey, upload.provider, upload)));
    }
  }

  redirect(`/apply?submitted=${encodeURIComponent(submittedApplicationId)}`);
}
