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
import { reapplicationForIntake } from '@/lib/hr/recruitment/recruitment-exceptions';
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

  const fileValue = formData.get('cv'); const file = fileValue instanceof File ? fileValue : null; const fileError = validateCvFile(file); const { parsed, fieldErrors } = formatFieldErrors(formData, fileError);
  if (!parsed.success || fileError || !file) return { ok: false, message: 'Please correct the highlighted fields.', values: preserveValues(formData), fieldErrors };

  const data = toStage1SubmissionPayload(parsed.data);
  const vacancySlug = valueOf(formData, 'vacancySlug');
  const submissionKey = valueOf(formData, 'submissionKey');
  const unavailable: Stage1FormState = { ok: false, message: 'Applications cannot be accepted for this vacancy. You may check the advertised vacancies or track an existing application.', values: preserveValues(formData), fieldErrors: {} };
  if (!vacancySlug || !/^[a-zA-Z0-9-]{16,160}$/.test(submissionKey)) return unavailable;
  const vacancyRecord = await prisma.hrVacancy.findFirst({ where: { publicSlug: vacancySlug, organization: { slug: 'zentric-analytics' } } });
  if (!vacancyRecord) return unavailable;
  const intakeToken = await candidateIntakeSessionToken();
  const verified = await readVerifiedCandidateIntake(prisma, vacancyRecord.organizationId, intakeToken, new Date(), vacancyRecord.id);
  if (!verified) return unavailable;
  const registeredApplicant = verified.identity.applicant;
  if (!registeredApplicant.firstName || !registeredApplicant.lastName ||
      data.firstName !== registeredApplicant.firstName || data.lastName !== registeredApplicant.lastName ||
      data.email.trim().toLowerCase() !== registeredApplicant.email.trim().toLowerCase()) return unavailable;
  const priorWhere = { submissionKey, organizationId: vacancyRecord.organizationId, vacancyId: vacancyRecord.id,
    candidateIdentityId: verified.identity.id, applicantId: registeredApplicant.id };
  const prior = await prisma.jobApplication.findFirst({ where: priorWhere, select: { applicationReference: true, applicationId: true } });
  if (prior) redirect(`/apply?submitted=${encodeURIComponent(prior.applicationReference ?? prior.applicationId)}`);
  if (!(await publicVacancyAvailability(prisma, vacancyRecord, new Date())).available) return unavailable;
  const savedUploads: Awaited<ReturnType<typeof savePrivateUpload>>[] = [];
  let submittedApplicationId = '';
  let committedStorageKey: string | null = null;
  let cleanupVerified = false;
  try {
    const result = await createApplicationWithRetry(async (applicationPublicId) => {
      const upload = await savePrivateUpload(file, applicationPublicId);
      savedUploads.push(upload);
      return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        const organizationId = vacancyRecord.organizationId;
        const identity = await lockVerifiedCandidateIntake(tx, organizationId, intakeToken, vacancyRecord.id);
        if (identity.identity.id !== verified.identity.id || identity.identity.applicantId !== registeredApplicant.id) throw new VacancyIntakeUnavailableError();
        const prior = await tx.jobApplication.findFirst({ where: priorWhere });
        if (prior) return { application: prior, storageKey: null };
        const { vacancy, reviewer } = await requireVacancyIntake(tx, vacancyRecord.id, organizationId);
        const applicant = identity.identity.applicant;
        if (applicant.email !== registeredApplicant.email || applicant.firstName !== registeredApplicant.firstName ||
            applicant.lastName !== registeredApplicant.lastName) throw new VacancyIntakeUnavailableError();
        const reapplicationGrantId = await reapplicationForIntake(tx, { organizationId, vacancyId: vacancy.id,
          candidateIdentityId: identity.identity.id, applicantId: applicant.id, policy: identity.policy });
        const applicationReference = await nextRecruitmentPublicNumber(tx, "APPLICATION");
        const application = await tx.jobApplication.create({ data: { organizationId, vacancyId: vacancy.id, applicationId: applicationPublicId,
          applicationReference, submissionKey, applicantId: applicant.id, candidateIdentityId: identity.identity.id, reapplicationGrantId,
          roleAppliedFor: vacancy.title, workModePreference: data.workMode, experienceLevel: data.experienceLevel, skills: data.skills,
          portfolioUrl: data.portfolioUrl || null, message: data.message, privacyConsent: true, status: 'Pending Review', recruitmentStatus: "PENDING_REVIEW",
          assignedHiringTeamId: vacancy.hiringTeamId, applicationOwnerId: reviewer.id, currentStageOrder: 1 } });
        await createStageRows(application.id, tx);
        const stage1 = await tx.hiringStage.findFirstOrThrow({ where: { applicationId: application.id, stageOrder: 1 } });
        await tx.hiringStage.update({ where: { id: stage1.id }, data: { submittedAt: new Date(), status: 'Under Review' } });
        const submission = await tx.stageSubmission.create({ data: { stageId: stage1.id, version: 1, status: 'Under Review', payload: data, submittedAt: new Date() } });
        const doc = await tx.uploadedDocument.create({ data: { applicationId: application.id, kind: 'Stage 1 CV', fileName: file.name, mimeType: file.type || 'application/octet-stream', sizeBytes: file.size, ...upload, restricted: true } });
        await tx.applicantDocument.create({ data: { submissionId: submission.id, uploadedDocumentId: doc.id } });
        await tx.electronicSignature.create({ data: { submissionId: submission.id, typedName: data.signatureName, confirmed: true, ipHash, userAgent: h.get('user-agent') } });
        await tx.auditLog.create({ data: { applicationId: application.id, actorType: 'applicant', actorRef: 'masked-email', action: 'Application submitted', metadata: { applicationId: applicationPublicId } } });
        await tx.hrApplicationStageHistory.create({ data: { organizationId, applicationId: application.id, newState: "PENDING_REVIEW", actorType: "APPLICANT", reason: "Application submitted", source: "PUBLIC_PORTAL", correlationId: submissionKey } });
        await tx.hrApplicationReviewTask.create({ data: { organizationId, applicationId: application.id, hiringTeamId: vacancy.hiringTeamId, ownerUserId: reviewer.id, idempotencyKey: `application-review:${application.id}` } });
        await appendHrAudit(tx, { organizationId, entityType: "JobApplication", entityId: application.id, action: "hr.recruitment.application.submitted", newValues: { applicationReference, vacancyNumber: vacancy.vacancyNumber, status: "PENDING_REVIEW", reviewerId: reviewer.id, reviewRoute: reviewer.route, candidateIdentityId: identity.identity.id, reapplicationGrantId }, reason: "Applicant submitted an application", correlationId: submissionKey });
        await enqueueHrEmail(tx, { organizationId, recipient: reviewer.email, template: "hr-new-application", subject: "A new application is ready for review", payload: { applicationReference, vacancyNumber: vacancy.vacancyNumber, href: `/hr/recruitment/${application.id}` }, idempotencyKey: `new-application:${application.id}:${reviewer.id}` });
        await enqueueHrEmail(tx, { organizationId, recipient: applicant.email, template: "hr-application-confirmation", subject: "We received your application", payload: { applicationReference, vacancyNumber: vacancy.vacancyNumber, href: "/track" }, idempotencyKey: `application-confirmation:${application.id}` });
        return { application, storageKey: upload.storageKey };
      });
    });
    committedStorageKey = result.storageKey;
    submittedApplicationId = result.application.applicationReference ?? result.application.applicationId;
    cleanupVerified = true;
  } catch (error) {
    const prior = await prisma.jobApplication.findFirst({ where: priorWhere, select: { applicationReference: true, applicationId: true,
      documents: { where: { storageKey: { in: savedUploads.map(upload => upload.storageKey) } }, select: { storageKey: true }, take: 1 } } });
    cleanupVerified = true;
    if (prior) {
      committedStorageKey = prior.documents[0]?.storageKey ?? null;
      redirect(`/apply?submitted=${encodeURIComponent(prior.applicationReference ?? prior.applicationId)}`);
    }
    if (error instanceof VacancyIntakeUnavailableError || (error as { code?: string })?.code === 'P2002') return unavailable;
    if (error instanceof PrivateUploadContentError) {
      return { ok: false, message: 'Please select a valid document and submit again.', values: preserveValues(formData), fieldErrors: { cv: error.message } };
    }
    if (error instanceof PrivateUploadStorageConfigurationError) {
      const provider = selectedStorageProvider();
      console.error('applicationUploadStorageRejected', {
        reason: 'PRIVATE_UPLOAD_ROOT missing',
        provider,
        environment: {
          nodeEnv: process.env.NODE_ENV,
          vercelEnv: process.env.VERCEL_ENV,
          appEnv: process.env.APP_ENV,
        },
        outcome: 'upload rejected before DB metadata creation',
      });
      const message = provider === LOCAL_PRIVATE_PROVIDER
        ? 'Application upload storage is not configured. Please contact support.'
        : 'Application upload storage is unavailable. Please contact support.';
      return { ok: false, message, values: preserveValues(formData), fieldErrors: {} };
    }
    throw error;
  } finally {
    if (cleanupVerified) await Promise.allSettled(savedUploads.filter(upload => upload.storageKey !== committedStorageKey)
      .map(upload => deletePrivateUpload(upload.storageKey, upload.provider, upload)));
  }

  redirect(`/apply?submitted=${encodeURIComponent(submittedApplicationId)}`);
}
