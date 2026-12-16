'use server';
import { randomUUID } from 'node:crypto';
import { nextSubmissionVersion } from '@/lib/candidate-submission';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getAdminSession } from '@/lib/admin-auth';
import { requireAuthenticatedUser } from '@/lib/hr/permissions/authorize';
import { assertRecruitmentStageAccess } from '@/lib/hr/recruitment/stage-access';
import { StageAuthorityError } from '@/lib/hr/recruitment/stage-authority-error';
import { StageSubmissionChangedError } from '@/lib/hr/recruitment/stage-submission-guard';
import { recordStage2IdentityDecision, Stage2IdentityEvidenceBlocked } from '@/lib/hr/recruitment/stage2-identity';
import { RecruitmentDocumentInspectionError } from '@/lib/hr/recruitment/document-inspection-readiness';
import { setApplicationDeleted } from '@/lib/hr/recruitment/record-retention';
import { createApprovedAgreementHandover } from '@/lib/hr/recruitment/offers';
import { hasCurrentPrimaryAdminAuthority } from '@/lib/hr/permissions/primary-admin';
import { completeReviewedRecruitment } from '@/lib/hr/recruitment/reviewed-completion';
import { HandoverEvidenceBlocked, requireApplicationHandoverVerification } from '@/lib/hr/recruitment/verification-evidence';
import { finalizationFailure } from '@/lib/hr/recruitment/finalization-diagnostics';
import { FinalHiringBlocked, lockFinalHiringCase, finalHiringSnapshot, recordPrimaryHiringDecision, requirePrimaryFinalHiringAuthority } from '@/lib/hr/recruitment/final-hiring';
import { agreementContentDigest, requireAgreementOffer, requireSignedAgreementRevision } from '@/lib/hr/recruitment/agreement-revisions';
import { stageOneCorrectionSchema } from '@/lib/hr/recruitment/candidate-corrections';
import { enqueueHrEmail } from '@/lib/hr/notifications/outbox';
import { stageDecisionIsRepeat } from '@/lib/workflow';
import { approveStage1, approveStage2, approveStage3, recordAdminStage1Action, recordAdminStage2Action, recordAdminStage3Action, StageActionError } from '@/lib/workflow';
import { recordReviewedStageRejection } from '@/lib/hr/recruitment/stage-status';
import { ScreeningOutstandingError } from '@/lib/hr/recruitment/screening-progress';
import { z, ZodError } from 'zod';
import { maskGeneric, sha256 } from '@/lib/security';
import { releaseStage3Instructions, saveStage3Draft, Stage3InstructionConflict } from '@/lib/hr/recruitment/stage3-instructions';
import { parseStage3DraftForm, type Stage3FormState } from '@/lib/hr/recruitment/stage3-form-state';
import { sendAndRecordEmail } from '@/lib/email';
import { prisma } from '@/lib/prisma';
import { deletePrivateUpload } from '@/lib/storage';
import { stage5AgreementSchema, toStage5RoleSchedule, stage6AdminDecisionSchema, stage7AdminDecisionSchema, stage8AdminFinalDecisionSchema, stage8ChecklistKeys, toStage8ChecklistPayload } from '@/lib/hiring';
import { stage2RejectedEmail, stage3CorrectionRequestedEmail, stage3RejectedEmail, stage4UnlockedEmail, stage6CorrectionRequestedEmail, stage6RejectedEmail, stage7UnlockedEmail, stage7CorrectionRequestedEmail, stage7RejectedEmail, stage8UnlockedEmail } from '../../../lib/email-templates';

function logAdminDiagnostics(diagnostics: Record<string, unknown>) { console.info('adminStageActionDiagnostics', diagnostics); }
async function stageActor(applicationId: string, stage: number, expectedSubmissionId?: FormDataEntryValue | null) {
  const snapshot = expectedSubmissionId === undefined ? undefined : typeof expectedSubmissionId === 'string' ? expectedSubmissionId : null;
  const auth = await requireAuthenticatedUser();
  try {
    await prisma.$transaction((tx) => assertRecruitmentStageAccess(tx, { applicationId, stage, organizationId: auth.user.organizationId, actorUserId: auth.user.id, expectedSubmissionId: snapshot }));
  } catch (error) {
    if (error instanceof StageSubmissionChangedError) redirect(redirectPath(applicationId, '?error=stage_submission_changed'));
    if (error instanceof StageAuthorityError || (error as { code?: string })?.code === 'P2025') redirect(redirectPath(applicationId, '?error=stage_authority_changed'));
    throw error;
  }
  return { ...auth.user, recruitmentStage: stage, expectedSubmissionId: snapshot };
}
async function recheckStageActor(tx: Parameters<typeof assertRecruitmentStageAccess>[0], applicationId: string, actor: Awaited<ReturnType<typeof stageActor>>) {
  try {
    return await assertRecruitmentStageAccess(tx, { applicationId, stage: actor.recruitmentStage, organizationId: actor.organizationId, actorUserId: actor.id, expectedSubmissionId: actor.expectedSubmissionId });
  } catch (error) {
    // A redirect thrown inside the transaction rolls it back before any email.
    if (error instanceof StageSubmissionChangedError) redirect(redirectPath(applicationId, '?error=stage_submission_changed'));
    if (error instanceof StageAuthorityError || (error as { code?: string })?.code === 'P2025') redirect(redirectPath(applicationId, '?error=stage_authority_changed'));
    throw error;
  }
}
async function repeatedStageDecision(tx: Parameters<typeof assertRecruitmentStageAccess>[0], applicationId: string, stageOrder: number, approving: boolean, negativeDecision?: 'correction' | 'reject') {
  const app = await tx.jobApplication.findUniqueOrThrow({ where: { id: applicationId } });
  const stage = await tx.hiringStage.findFirstOrThrow({ where: { applicationId, stageOrder } });
  const repeatedApproval = stageDecisionIsRepeat(app, stage, approving);
  // Called under the application decision lock. Preserve the first negative
  // decision until a candidate resubmission puts this stage Under Review again.
  if (negativeDecision && stage.status === (negativeDecision === 'correction' ? 'Correction Requested' : 'Rejected')) {
    redirect(redirectPath(applicationId, '?success=decision_already_recorded'));
  }
  if (!repeatedApproval && (stageOrder === 6 || stageOrder === 7) && !['Under Review', 'Submitted'].includes(stage.status)) {
    throw new StageActionError('review_not_ready', 'The current candidate submission is not ready for review.');
  }
  return repeatedApproval;
}
async function lockStageDecision(tx: Parameters<typeof assertRecruitmentStageAccess>[0], applicationId: string, organizationId: string) {
  // Serialize decisions for this application before re-reading authority and
  // stage state. The lock is held until the entire decision commits or rolls back.
  await tx.$queryRaw`SELECT "id" FROM "JobApplication" WHERE "id" = ${applicationId} AND "organizationId" = ${organizationId} FOR UPDATE`;
}
async function legacyRecordsReadOnly(): Promise<NonNullable<Awaited<ReturnType<typeof getAdminSession>>>> {
  throw new Error('Legacy record deletion and restoration are disabled during HRMS migration. Records are preserved.');
}
function redirectPath(applicationId?: string | null, params = '') { return applicationId ? `/hr/recruitment/${applicationId}${params}` : `/hr/recruitment${params}`; }

function stageReviewFailure(applicationId: string, error: unknown) {
  const code = error instanceof ScreeningOutstandingError ? 'screening_outstanding'
    : error instanceof Stage2IdentityEvidenceBlocked ? 'stage2_identity_required'
    : error instanceof StageActionError && error.code === 'review_not_ready' ? 'review_not_ready'
    : (error as { code?: string })?.code === 'P2034' ? 'stage_submission_changed' : 'action_failed';
  return redirectPath(applicationId, `?error=${code}`);
}

function refreshStageReview(applicationId: string) {
  revalidatePath('/hr/recruitment');
  revalidatePath('/hr/admin/recruitment');
  if (applicationId) {
    revalidatePath(`/hr/recruitment/${applicationId}`);
    revalidatePath(`/hr/recruitment/${applicationId}/tools`);
  }
}

async function safeSendEmail(input: { applicationId: string; template: string; subject: string; body: string; html: string }) {
  try {
    const app = await prisma.jobApplication.findUnique({ where: { id: input.applicationId }, include: { applicant: true } });
    if (!app) return { attempted: false, status: 'application_missing' };
    const record = await sendAndRecordEmail({ applicationId: input.applicationId, to: app.applicant.email, template: input.template, subject: input.subject, body: input.body, html: input.html });
    return { attempted: true, status: record.status };
  } catch (error) {
    return { attempted: true, status: 'failed', errorName: error instanceof Error ? error.name : 'UnknownError' };
  }
}

export async function adminStage1Action(formData: FormData) {
  const applicationIdValue = formData.get('applicationDbId');
  const applicationId = typeof applicationIdValue === 'string' ? applicationIdValue : '';
  const actionValue = formData.get('action');
  const action = typeof actionValue === 'string' ? actionValue : '';
  const notesValue = formData.get('notes');
  const notes = typeof notesValue === 'string' ? notesValue : '';
  const diagnostics: Record<string, unknown> = { adminStageActionRequested: true, adminAuthenticated: false, action, applicationIdPresent: Boolean(applicationId), applicationFound: false, stage1Found: false, stage2Found: false, previousStage1Status: null, approvalTransactionSucceeded: false, emailAttempted: false, emailStatus: 'not_attempted', redirectStatus: null };
  let destination = redirectPath(applicationId, '?error=action_failed');

  try {
    const adminSession = await stageActor(applicationId, 1, formData.get('expectedSubmissionId'));
    diagnostics.adminAuthenticated = Boolean(adminSession);
    diagnostics.adminActionSessionPresent = Boolean(adminSession);
    if (!adminSession) {
      diagnostics.redirectStatus = 'login';
      destination = '/admin/login';
    } else if (!applicationId) {
      diagnostics.redirectStatus = 'missing_application_id';
      destination = redirectPath(null, '?error=action_failed');
    } else if (!['approve', 'reject', 'correction'].includes(action)) {
      diagnostics.redirectStatus = 'invalid_action';
      destination = redirectPath(applicationId, '?error=invalid_action');
    } else {
      const app = await prisma.jobApplication.findUnique({ where: { id: applicationId }, select: { id: true, applicationId: true, deletedAt: true } });
      diagnostics.applicationFound = Boolean(app);
      if (!app) {
        diagnostics.redirectStatus = 'missing_application';
        destination = redirectPath(null, '?error=action_failed');
      } else if (app.deletedAt) {
        diagnostics.redirectStatus = 'restore_before_stage_action';
        destination = redirectPath(applicationId, '?error=restore_before_stage_action');
      } else if (action === 'approve') {
      const result = await approveStage1(applicationId, adminSession.email, notes, (tx) => recheckStageActor(tx, applicationId, adminSession));
      diagnostics.stage1Found = result.stage1Found; diagnostics.stage2Found = result.stage2Found; diagnostics.previousStage1Status = result.previousStage1Status; diagnostics.approvalTransactionSucceeded = true;
      diagnostics.emailStatus = result.alreadyApproved ? 'not_required' : 'queued';
      destination = redirectPath(applicationId, `?success=${result.alreadyApproved ? 'already_approved' : 'approved'}`);
      } else {
      const workflowAction = action === 'reject' ? 'Rejected' : 'Correction Requested';
      const correction = action === 'correction' ? stageOneCorrectionSchema.parse({
        submissionId: adminSession.expectedSubmissionId, instructions: formData.get('candidateInstructions'), fields: formData.getAll('correctionFields'),
      }) : undefined;
      const result = await recordAdminStage1Action(applicationId, workflowAction, adminSession.email, notes, async (tx) => { await lockStageDecision(tx, applicationId, adminSession.organizationId); return recheckStageActor(tx, applicationId, adminSession); }, correction);
      diagnostics.stage1Found = result.stage1Found; diagnostics.previousStage1Status = result.previousStage1Status; diagnostics.approvalTransactionSucceeded = true;
      diagnostics.emailStatus = result.alreadySameStatus ? 'not_required' : 'queued';
      destination = redirectPath(applicationId, `?success=${result.alreadySameStatus ? 'decision_already_recorded' : action === 'reject' ? 'rejected' : 'correction'}`);
      }
    }
  } catch (error) {
    diagnostics.errorName = error instanceof Error ? error.name : 'UnknownError';
    if ((error as Error).message === 'NEXT_REDIRECT') throw error;
    if (error instanceof StageActionError && error.code === 'missing_stage') destination = redirectPath(applicationId, '?error=missing_stage');
    else if (error instanceof StageActionError && error.code === 'missing_application') destination = redirectPath(null, '?error=action_failed');
    else if (error instanceof ZodError && action === 'correction') destination = redirectPath(applicationId, '?error=stage1_correction_validation');
    else destination = stageReviewFailure(applicationId, error);
  } finally {
    refreshStageReview(applicationId);
    diagnostics.redirectStatus = destination;
    logAdminDiagnostics(diagnostics);
  }
  redirect(destination);
}

function deleteRedirect(code: string, applicationId?: string | null) {
  return redirectPath(applicationId, code ? `?${code}` : '');
}

function safeReason(value: FormDataEntryValue | null) {
  return typeof value === 'string' ? value.trim().slice(0, 500) : '';
}

export async function softDeleteApplicationAction(formData: FormData) {
  const applicationId = String(formData.get('applicationDbId') ?? '');
  const confirmation = String(formData.get('confirmDelete') ?? '');
  const reason = safeReason(formData.get('deleteReason'));
  let destination = deleteRedirect('error=delete_failed', applicationId);
  const auth = await requireAuthenticatedUser();
  const adminSession = auth.user;
  if (!adminSession) redirect('/admin/login');
  if (!applicationId || confirmation !== 'DELETE') redirect(deleteRedirect('error=invalid_confirmation', applicationId));
  try {
    await prisma.$transaction(tx => setApplicationDeleted(tx, { applicationId, organizationId: auth.user.organizationId, actorUserId: auth.user.id, deleted: true, reason }), { isolationLevel: 'Serializable' });
    destination = '/hr/recruitment/archive?success=soft_deleted';
  } catch { destination = deleteRedirect('error=delete_failed', applicationId); }
  revalidatePath('/admin/applications'); revalidatePath('/admin/applications/deleted'); if (applicationId) revalidatePath(`/admin/applications/${applicationId}`);
  revalidatePath('/hr/recruitment'); revalidatePath('/hr/recruitment/archive');
  redirect(destination);
}

export async function restoreApplicationAction(formData: FormData) {
  const applicationId = String(formData.get('applicationDbId') ?? '');
  let destination = '/admin/applications/deleted?error=action_failed';
  const auth = await requireAuthenticatedUser();
  const adminSession = auth.user;
  if (!adminSession) redirect('/admin/login');
  try {
    await prisma.$transaction(tx => setApplicationDeleted(tx, { applicationId, organizationId: auth.user.organizationId, actorUserId: auth.user.id, deleted: false, reason: '' }), { isolationLevel: 'Serializable' });
    destination = `/hr/recruitment/${applicationId}?success=restored`;
  } catch { destination = '/admin/applications/deleted?error=action_failed'; }
  revalidatePath('/admin/applications'); revalidatePath('/admin/applications/deleted'); if (applicationId) revalidatePath(`/admin/applications/${applicationId}`);
  revalidatePath('/hr/recruitment'); revalidatePath('/hr/recruitment/archive');
  redirect(destination);
}

export async function permanentlyDeleteApplicationAction(formData: FormData) {
  const applicationId = String(formData.get('applicationDbId') ?? '');
  const typedPublicId = String(formData.get('confirmationApplicationId') ?? '').trim();
  let destination = '/admin/applications/deleted?error=delete_failed';
  const diagnostics: Record<string, unknown> = { adminAction: 'permanent_delete_application', applicationPublicIdPresent: Boolean(typedPublicId), applicationFound: false, isSoftDeleted: false, confirmationMatches: false, relatedRecordsCounted: false, privateFilesDeleted: false, dbDeleteSucceeded: false, redirectStatus: null };
  const adminSession = await legacyRecordsReadOnly();
  if (!adminSession) redirect('/admin/login');
  try {
    const app = await prisma.jobApplication.findUnique({ where: { id: applicationId }, include: { documents: { select: { id: true, storageKey: true, provider: true } } } });
    diagnostics.applicationFound = Boolean(app); diagnostics.isSoftDeleted = Boolean(app?.deletedAt); diagnostics.confirmationMatches = Boolean(app && app.applicationId === typedPublicId);
    if (!app || !app.deletedAt) destination = '/admin/applications/deleted?error=restore_before_stage_action';
    else if (app.applicationId !== typedPublicId) destination = `/admin/applications/${applicationId}?error=invalid_confirmation`;
    else {
      const stageIds = (await prisma.hiringStage.findMany({ where: { applicationId }, select: { id: true } })).map((s) => s.id);
      const submissionIds = (await prisma.stageSubmission.findMany({ where: { stageId: { in: stageIds } }, select: { id: true } })).map((s) => s.id);
      diagnostics.relatedRecordsCounted = true;
      let filesReady = false;
      try { await Promise.all(app.documents.map((d) => deletePrivateUpload(d.storageKey, d.provider))); diagnostics.privateFilesDeleted = true; filesReady = true; } catch (error) { diagnostics.errorName = error instanceof Error ? error.name : 'UnknownError'; destination = `/admin/applications/${applicationId}?error=file_delete_failed`; console.info('adminPermanentDeleteDiagnostics', { ...diagnostics, redirectStatus: destination }); }
      if (filesReady) await prisma.$transaction(async (tx) => {
        await tx.applicantDocument.deleteMany({ where: { OR: [{ submissionId: { in: submissionIds } }, { uploadedDocumentId: { in: app.documents.map((d) => d.id) } }] } });
        await tx.electronicSignature.deleteMany({ where: { submissionId: { in: submissionIds } } });
        await tx.stageSubmission.deleteMany({ where: { id: { in: submissionIds } } });
        await tx.stageApproval.deleteMany({ where: { stageId: { in: stageIds } } });
        await tx.hiringStage.deleteMany({ where: { id: { in: stageIds } } });
        await tx.emailNotification.deleteMany({ where: { applicationId } });
        await tx.adminNote.deleteMany({ where: { applicationId } });
        await tx.applicationAccessCode.deleteMany({ where: { applicationId } });
        await tx.auditLog.deleteMany({ where: { applicationId } });
        await tx.uploadedDocument.deleteMany({ where: { applicationId } });
        await tx.jobApplication.delete({ where: { id: applicationId } });
        const remaining = await tx.jobApplication.count({ where: { applicantId: app.applicantId } });
        if (remaining === 0) await tx.applicant.delete({ where: { id: app.applicantId } });
      });
      if (filesReady) { diagnostics.dbDeleteSucceeded = true; destination = '/admin/applications/deleted?success=permanent_deleted'; }
    }
  } catch (error) { diagnostics.errorName = error instanceof Error ? error.name : 'UnknownError'; destination = '/admin/applications/deleted?error=delete_failed'; }
  finally { diagnostics.redirectStatus = destination; console.info('adminPermanentDeleteDiagnostics', diagnostics); revalidatePath('/admin/applications'); revalidatePath('/admin/applications/deleted'); }
  redirect(destination);
}

export async function adminStage2Action(formData: FormData) {
  const applicationId = String(formData.get('applicationDbId') ?? '');
  const action = String(formData.get('action') ?? '');
  const notes = String(formData.get('notes') ?? '').slice(0, 500);
  let destination = redirectPath(applicationId, '?error=action_failed');
  const diagnostics: Record<string, unknown> = { adminStage2ActionRequested: true, adminAuthenticated: false, action, applicationIdPresent: Boolean(applicationId), transactionSucceeded: false, emailAttempted: false, emailStatus: 'not_attempted' };
  try {
    const adminSession = await stageActor(applicationId, 2, formData.get('expectedSubmissionId'));
    diagnostics.adminAuthenticated = Boolean(adminSession);
    if (!adminSession) destination = '/admin/login';
    else if (!['approve', 'reject', 'correction'].includes(action)) destination = redirectPath(applicationId, '?error=invalid_action');
    else {
      const app = await prisma.jobApplication.findUnique({ where: { id: applicationId }, select: { id: true, applicationId: true, deletedAt: true } });
      if (!app) destination = redirectPath(null, '?error=action_failed');
      else if (app.deletedAt) destination = redirectPath(applicationId, '?error=restore_before_stage_action');
      else if (action === 'approve') {
        const result = await approveStage2(applicationId, adminSession.email, notes, (tx) => recheckStageActor(tx, applicationId, adminSession));
        diagnostics.transactionSucceeded = true;
        diagnostics.emailStatus = result.alreadyApproved ? 'not_required' : 'deferred_until_stage3_release';
        destination = redirectPath(applicationId, `?success=${result.alreadyApproved ? 'stage2_already_approved' : 'stage2_approved'}`);
      } else {
        const result = await recordAdminStage2Action(applicationId, action === 'reject' ? 'Rejected' : 'Correction Requested',
          adminSession.email, notes, async (tx) => {
            await lockStageDecision(tx, applicationId, adminSession.organizationId);
            return recheckStageActor(tx, applicationId, adminSession);
          }, { submissionId: adminSession.expectedSubmissionId ?? null, instructions: formData.get('candidateInstructions') });
        diagnostics.transactionSucceeded = true;
        const email = result.alreadySameStatus ? { attempted: false, status: 'not_required' }
          : action === 'correction' ? { attempted: false, status: result.notificationQueued ? 'queued' : 'suppressed' }
          : await safeSendEmail({ applicationId, template: 'stage-2-rejected', ...stage2RejectedEmail({ applicationId: app.applicationId }) });
        diagnostics.emailAttempted = email.attempted; diagnostics.emailStatus = email.status;
        const warning = result.alreadySameStatus || ['sent', 'queued'].includes(email.status) ? '' : '&warning=email_failed';
        destination = redirectPath(applicationId, `?success=${result.alreadySameStatus ? 'decision_already_recorded' : action === 'reject' ? 'stage2_rejected' : 'stage2_correction'}${warning}`);
      }
    }
  } catch (error) {
    if ((error as Error).message === 'NEXT_REDIRECT') throw error;
    diagnostics.errorName = error instanceof Error ? error.name : 'UnknownError';
    destination = error instanceof ZodError && action === 'correction'
      ? redirectPath(applicationId, '?error=stage2_correction_validation') : stageReviewFailure(applicationId, error);
  }
  finally { refreshStageReview(applicationId); logAdminDiagnostics(diagnostics); }
  redirect(destination);
}

export async function adminStage2IdentityVerificationAction(formData: FormData) {
  const applicationId = String(formData.get('applicationDbId') ?? '');
  let destination = redirectPath(applicationId, '?error=identity_verification_failed');
  try {
    const input = z.object({
      applicationDbId: z.string().cuid(),
      expectedSubmissionId: z.string().cuid(),
      uploadedDocumentId: z.string().cuid(),
      decision: z.enum(['VERIFIED', 'NOT_VERIFIED']),
      reason: z.string().trim().min(10).max(1000),
      expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')),
      noExpiry: z.literal('on').optional(),
      qualifiedReviewer: z.literal('on').optional(),
    }).parse(Object.fromEntries(formData.entries()));
    const auth = await requireAuthenticatedUser();
    if (auth.user.organizationId === null) throw new StageAuthorityError('A scoped HR organization is required.');
    await prisma.$transaction((tx) => recordStage2IdentityDecision(tx, {
      organizationId: auth.user.organizationId, applicationId: input.applicationDbId,
      actorUserId: auth.user.id, uploadedDocumentId: input.uploadedDocumentId,
      expectedSubmissionId: input.expectedSubmissionId, decision: input.decision,
      reason: input.reason, expiryDate: input.expiryDate || undefined,
      noExpiry: input.noExpiry === 'on', qualifiedReviewer: input.qualifiedReviewer === 'on',
    }), { isolationLevel: 'Serializable' });
    destination = redirectPath(applicationId, `?success=${input.decision === 'VERIFIED' ? 'stage2_identity_verified' : 'stage2_identity_not_verified'}`);
  } catch (error) {
    if ((error as Error).message === 'NEXT_REDIRECT') throw error;
    destination = redirectPath(applicationId, error instanceof RecruitmentDocumentInspectionError
      ? `?error=stage2_inspection_${error.issue.toLowerCase()}`
      : error instanceof StageSubmissionChangedError ? '?error=stage2_inspection_submission_changed'
      : error instanceof StageAuthorityError ? '?error=stage2_identity_review_blocked' : '?error=identity_verification_failed');
  } finally {
    refreshStageReview(applicationId);
    revalidatePath(`/hr/admin/handovers`);
  }
  redirect(destination);
}

export async function adminStage3InstructionAction(_previous: Stage3FormState, formData: FormData): Promise<Stage3FormState> {
  const applicationId = String(formData.get('applicationDbId') ?? '');
  const action = formData.get('action');
  const diagnostics: Record<string, unknown> = {
    stage3InstructionActionRequested: true,
    applicationIdHash: applicationId ? maskGeneric(sha256(applicationId)).slice(0, 12) : null,
    requestedOperation: action === 'save' || action === 'release' ? action : 'invalid', adminAuthenticated: false, authorization: 'not_checked',
    validation: 'not_checked', metadataSaved: false, persistence: 'not_attempted',
    emailAttempted: false, emailStatus: 'not_attempted',
  };
  try {
    let auth;
    try {
      auth = await requireAuthenticatedUser();
    } catch (error) {
      if ((error as Error).message === 'NEXT_REDIRECT') {
        diagnostics.authorization = 'authentication_required';
        return { status: 'error', message: 'Sign in and complete any required verification in a new tab before retrying.' };
      }
      throw error;
    }
    diagnostics.adminAuthenticated = true;

    const scope = {
      applicationId, organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorEmail: auth.user.email,
    };
    const expected = {
      expectedRevision: String(formData.get('expectedRevision') ?? ''),
      expectedDraftRevision: String(formData.get('expectedDraftRevision') ?? ''),
    };
    if (action === 'save') {
      const parsed = parseStage3DraftForm(formData);
      if (!parsed.success) {
        diagnostics.validation = 'invalid';
        diagnostics.invalidFields = Object.keys(parsed.errors);
        return { status: 'error', message: 'Correct the highlighted Stage 3 fields and save again.', errors: parsed.errors };
      }
      diagnostics.validation = 'valid';
      const draft = await prisma.$transaction(tx => saveStage3Draft(tx, scope, expected, parsed.data));
      diagnostics.authorization = 'allowed';
      diagnostics.persistence = 'draft_saved';
      refreshStageReview(applicationId);
      return { status: 'success', message: 'Stage 3 draft saved. The candidate has not been notified.', draft };
    }
    if (action !== 'release' || !expected.expectedDraftRevision) {
      return { status: 'error', message: 'Save and review a Stage 3 draft before releasing it.' };
    }

    // Only the persisted draft can be released. Never accept posted replacement content.
    const result = await prisma.$transaction(tx => releaseStage3Instructions(tx, scope, expected));
    diagnostics.validation = 'valid';
    diagnostics.authorization = 'allowed';
    diagnostics.persistence = result.operation;
    diagnostics.metadataSaved = true;
    diagnostics.emailStatus = result.notificationQueued ? 'queued' : 'not_queued';
    refreshStageReview(applicationId);
    revalidatePath('/track/portal');
    return {
      status: 'success', message: result.operation === 'released' ? 'Stage 3 instructions released.' : 'Stage 3 instructions updated.',
      revision: result.metadata.updatedAt,
      notification: result.notificationQueued ? 'Candidate notification queued.'
        : 'The instructions are available in the candidate portal. No email was queued.',
    };
  } catch (error) {
    diagnostics.persistence = 'rejected';
    const code = (error as { code?: string })?.code;
    if (error instanceof StageAuthorityError || code === 'P2025') {
      diagnostics.authorization = 'denied';
      return { status: 'error', message: 'You no longer have access to manage Stage 3 instructions for this application.' };
    }
    if (error instanceof Stage3InstructionConflict) {
      diagnostics.authorization = 'allowed';
      diagnostics.persistence = error.code;
      return {
        status: 'error', message: error.code === 'closed' ? 'Stage 3 is no longer open for instruction edits.'
          : error.code === 'unchanged' ? 'These instructions are already published. Make a change before saving a new draft.'
          : error.code === 'response_exists' ? 'A candidate response is already on file. Request a Stage 3 correction before adding a new response or upload requirement.'
            : 'The draft or published instructions changed. Reload the application and review the current version before retrying.',
      };
    }
    diagnostics.failureCode = code === 'P2034' ? 'write_conflict' : 'action_failed';
    return { status: 'error', message: 'Stage 3 instructions could not be saved. Your entered values are still here. Try again.' };
  } finally {
    logAdminDiagnostics(diagnostics);
  }
}

export async function adminStage3Action(formData: FormData) {
  const applicationId = String(formData.get('applicationDbId') ?? '');
  const action = String(formData.get('action') ?? '');
  const notes = String(formData.get('notes') ?? '').slice(0, 500);
  let destination = redirectPath(applicationId, '?error=action_failed');
  const adminSession = await stageActor(applicationId, 3, formData.get('expectedSubmissionId'));
  if (!adminSession) redirect('/admin/login');
  const app = await prisma.jobApplication.findUnique({ where: { id: applicationId }, select: { applicationId: true, deletedAt: true } });
  if (!app) redirect(redirectPath(null, '?error=action_failed'));
  if (app.deletedAt) redirect(redirectPath(applicationId, '?error=restore_before_stage_action'));
  try {
    if (action === 'approve') {
      const result = await approveStage3(applicationId, adminSession.email, notes, async (tx) => {
        await lockStageDecision(tx, applicationId, adminSession.organizationId);
        return recheckStageActor(tx, applicationId, adminSession);
      });
      const email = result.alreadyApproved ? { attempted: false, status: 'not_required' } : await safeSendEmail({ applicationId, template: 'stage-4-unlocked', ...stage4UnlockedEmail({ applicationId: app.applicationId }) });
      destination = redirectPath(applicationId, `?success=${result.alreadyApproved ? 'stage3_already_approved' : 'stage3_approved'}${result.alreadyApproved || email.status === 'sent' ? '' : '&warning=email_failed'}`);
    } else if (['correction','reject'].includes(action)) {
      const result = await recordAdminStage3Action(applicationId, action === 'reject' ? 'Rejected' : 'Correction Requested', adminSession.email, notes, async (tx) => { await lockStageDecision(tx, applicationId, adminSession.organizationId); return recheckStageActor(tx, applicationId, adminSession); });
      const email = result.alreadySameStatus ? { attempted: false, status: 'not_required' } : await safeSendEmail({ applicationId, template: action === 'reject' ? 'stage-3-rejected' : 'stage-3-correction-requested', ...(action === 'reject' ? stage3RejectedEmail({ applicationId: app.applicationId }) : stage3CorrectionRequestedEmail({ applicationId: app.applicationId })) });
      destination = redirectPath(applicationId, `?success=${result.alreadySameStatus ? 'decision_already_recorded' : action === 'reject' ? 'stage3_rejected' : 'stage3_correction'}${result.alreadySameStatus || email.status === 'sent' ? '' : '&warning=email_failed'}`);
    } else destination = redirectPath(applicationId, '?error=invalid_action');
  } catch (error) {
    if ((error as Error).message === 'NEXT_REDIRECT') throw error;
    destination = stageReviewFailure(applicationId, error);
  }
  refreshStageReview(applicationId);
  redirect(destination);
}

export async function adminOfferAction(formData: FormData) {
  const applicationId = String(formData.get('applicationDbId') ?? '');
  const action = String(formData.get('action') ?? '');
  const actor = await stageActor(applicationId, 4);
  if (!actor) redirect('/admin/login');
  if (action !== 'withdraw') redirect(redirectPath(applicationId, '?error=governed_offer_required'));
  try {
    await prisma.$transaction(async (tx) => {
      await lockStageDecision(tx, applicationId, actor.organizationId);
      await recheckStageActor(tx, applicationId, actor);
      const governed = await tx.hrRecruitmentOffer.findFirst({
        where: { applicationId, organizationId: actor.organizationId }, select: { id: true },
      });
      if (governed) throw new Error('Use the versioned offer workflow.');
      const withdrawal = await tx.offer.updateMany({
        where: { applicationId, status: 'Released' }, data: { status: 'Withdrawn' },
      });
      if (withdrawal.count !== 1) throw new Error('No current released offer.');
      await tx.hiringStage.updateMany({ where: { applicationId, stageOrder: 4 }, data: { status: 'Available' } });
      await tx.jobApplication.updateMany({ where: { id: applicationId, organizationId: actor.organizationId }, data: { status: 'Offer Pending' } });
      await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: actor.email, action: 'Admin withdrew historical offer' } });
    }, { isolationLevel: 'Serializable' });
  } catch (error) {
    if ((error as Error).message === 'NEXT_REDIRECT') throw error;
    redirect(redirectPath(applicationId, '?error=action_failed'));
  }
  refreshStageReview(applicationId);
  redirect(redirectPath(applicationId, '?success=offer_withdrawn'));
}

export type Stage5DraftFormState = {
  status: 'idle' | 'error' | 'saved';
  values?: Record<string, string>;
  fieldErrors?: Record<string, string>;
  message?: string;
};

const stage5DraftFields = ['title', 'agreementText', 'roleOffered', 'departmentTeam', 'reportingManager', 'startDate', 'workMode',
  'compensationSalary', 'probationPeriod', 'workingHours', 'dutiesAndResponsibilities', 'confidentialityAndDataProtection',
  'equipmentAndSystemAccess', 'specialConditions', 'agreementExpiryDate'] as const;

export async function saveStage5DraftFormAction(_previous: Stage5DraftFormState, formData: FormData): Promise<Stage5DraftFormState> {
  const applicationId = String(formData.get('applicationDbId') ?? '');
  const values = Object.fromEntries(stage5DraftFields.map(key => [key, String(formData.get(key) ?? '')]));
  const adminSession = await stageActor(applicationId, 5);
  if (!adminSession) redirect('/admin/login');
  const parsed = stage5AgreementSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const field = String(issue.path[0] ?? 'form');
      if (!fieldErrors[field]) fieldErrors[field] = issue.message;
    }
    return { status: 'error', message: 'Correct the highlighted fields. Your entered information is still here.', fieldErrors, values };
  }
  try {
    await prisma.$transaction(async tx => {
      await lockStageDecision(tx, applicationId, adminSession.organizationId);
      await recheckStageActor(tx, applicationId, adminSession);
      const app = await tx.jobApplication.findFirstOrThrow({ where: { id: applicationId, organizationId: adminSession.organizationId, deletedAt: null } });
      const stage5 = await tx.hiringStage.findFirst({ where: { applicationId, stageOrder: 5 } });
      if (app.currentStageOrder !== 5 || !stage5 || !['Available', 'Correction Requested'].includes(stage5.status)) throw new Error('stage5_state_changed');
      const current = await tx.employmentAgreement.findUnique({ where: { applicationId } });
      const expectedAgreement = String(formData.get('expectedAgreementRevision') ?? '');
      if ((current?.updatedAt.toISOString() ?? '') !== expectedAgreement ||
          (current && (current.candidateSubmittedAt || ['Released', 'Submitted', 'Correction Requested', 'Approved', 'Rejected'].includes(current.status)))) {
        throw new Error('stage5_draft_stale');
      }
      const terms = await requireAgreementOffer(tx, { organizationId: adminSession.organizationId, applicationId });
      const parsedSchedule = toStage5RoleSchedule(parsed.data);
      const roleSchedule = { ...parsedSchedule,
        ...(terms.departmentNameSnapshot ? { departmentTeam: `${terms.departmentNameSnapshot} · ${terms.jobPositionNameSnapshot ?? terms.positionTitle}` } : {}),
      };
      if (roleSchedule.startDate !== (terms.startLocalDate ?? terms.startDate?.toISOString().slice(0, 10))) throw new Error('stage5_offer_start_mismatch');
      if (roleSchedule.roleOffered !== terms.positionTitle) throw new Error('stage5_offer_role_mismatch');
      if (roleSchedule.compensationSalary !== `${terms.salary.toString()} ${terms.currency}`) throw new Error('stage5_offer_compensation_mismatch');
      if (roleSchedule.workMode !== terms.workMode) throw new Error('stage5_offer_workmode_mismatch');
      const content = { title: parsed.data.title, agreementText: parsed.data.agreementText, roleSchedule };
      const digest = agreementContentDigest(terms.id, content);
      const draftVersion = (current?.draftVersion ?? 0) + 1;
      const agreement = await tx.employmentAgreement.upsert({
        where: { applicationId },
        create: { applicationId, ...content, status: 'Draft', draftVersion, draftDigest: digest, draftAcceptedOfferVersionId: terms.id },
        update: { ...content, status: 'Draft', draftVersion, draftDigest: digest, draftAcceptedOfferVersionId: terms.id },
        include: { activeRevision: true },
      });
      await tx.hiringStage.update({ where: { id: stage5.id }, data: { status: 'Available', unlockedAt: stage5.unlockedAt ?? new Date() } });
      await tx.jobApplication.update({ where: { id: applicationId }, data: { status: 'Agreement Pending', currentStageOrder: 5, version: { increment: 1 } } });
      await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: adminSession.email, action: 'Admin saved Stage 5 agreement draft',
        metadata: { draftVersion: agreement.draftVersion, draftDigest: agreement.draftDigest, acceptedOfferVersionId: terms.id } } });
    }, { isolationLevel: 'Serializable' });
  } catch (error) {
    const code = (error as { code?: string }).code;
    const message = (error as Error).message;
    const fieldErrors: Record<string, string> | undefined = message === 'stage5_offer_role_mismatch' ? { roleOffered: 'The job position must match the accepted offer.' }
      : message === 'stage5_offer_start_mismatch' || message.includes('reconciled employment start') ? { startDate: 'The start date must match the accepted offer.' }
      : message === 'stage5_offer_compensation_mismatch' ? { compensationSalary: 'Compensation must match the accepted offer.' }
      : message === 'stage5_offer_workmode_mismatch' ? { workMode: 'Work mode must match the accepted offer.' }
      : message.includes('current approved offer') ? { form: 'An approved offer accepted by this candidate is required before saving.' }
      : undefined;
    return { status: 'error', message: fieldErrors ? 'The accepted offer does not match these agreement terms.'
      : code === 'P2034' ? 'The draft changed during saving. Reload and review the current saved values.'
      : 'The draft could not be saved because the Stage 5 state changed. Reload and review the current application.', fieldErrors, values };
  }
  refreshStageReview(applicationId);
  return { status: 'saved' };
}

export async function adminStage5AgreementAction(formData: FormData) {
  const applicationId = String(formData.get('applicationDbId') ?? '');
  const action = String(formData.get('action') ?? 'draft');
  const releasing = action === 'release';
  let destination = redirectPath(applicationId, '?error=action_failed');
  const adminSession = await stageActor(applicationId, 5);
  if (!adminSession) redirect('/admin/login');
  try {
    if (!['draft', 'release'].includes(action)) redirect(redirectPath(applicationId, '?error=invalid_action'));
    const parsed = releasing ? null : stage5AgreementSchema.safeParse(Object.fromEntries(formData.entries()));
    if (parsed && !parsed.success) redirect(redirectPath(applicationId, '?error=stage5_validation'));
    const app = await prisma.jobApplication.findUnique({ where: { id: applicationId }, include: { applicant: true, stages: true, offer: true, employmentAgreement: true } });
    const stage5 = app?.stages.find((s) => s.stageOrder === 5);
    if (!app) redirect(redirectPath(null, '?error=action_failed'));
    if (app.deletedAt) redirect(redirectPath(applicationId, '?error=restore_before_stage_action'));
    if (!stage5) redirect(redirectPath(applicationId, '?error=missing_stage'));
    if (app.currentStageOrder !== 5 || !['Available', 'Correction Requested'].includes(stage5.status)) {
      redirect(redirectPath(applicationId, '?error=stage5_stale'));
    }
    if (app.offer?.status !== 'Accepted') redirect(redirectPath(applicationId, '?error=stage5_offer_required'));
    if (app.employmentAgreement && ['Released','Approved','Rejected','Submitted','Correction Requested'].includes(app.employmentAgreement.status)) redirect(redirectPath(applicationId, '?error=invalid_action'));
    await prisma.$transaction(async (tx) => {
      await lockStageDecision(tx, applicationId, adminSession.organizationId);
      await recheckStageActor(tx, applicationId, adminSession);
      await repeatedStageDecision(tx, applicationId, 5, false);
      const current = await tx.employmentAgreement.findUnique({ where: { applicationId }, include: { activeRevision: true } });
      const expectedAgreement = String(formData.get('expectedAgreementRevision') ?? '');
      if ((current?.updatedAt.toISOString() ?? '') !== expectedAgreement ||
          (current && (current.candidateSubmittedAt || ['Released', 'Submitted', 'Correction Requested', 'Approved', 'Rejected'].includes(current.status)))) {
        throw new Error('The agreement changed or has signed evidence. Reload or use the governed correction process.');
      }
      const terms = await requireAgreementOffer(tx, { organizationId: adminSession.organizationId, applicationId });
      let agreement = current;
      let content: { title: string; agreementText: string; roleSchedule: ReturnType<typeof toStage5RoleSchedule> };
      let digest: string;
      if (releasing) {
        const expectedDraftVersion = Number(formData.get('expectedDraftVersion'));
        const expectedDraftDigest = String(formData.get('expectedDraftDigest') ?? '');
        if (!current || current.status !== 'Draft' || !current.draftDigest ||
            current.draftVersion !== expectedDraftVersion || current.draftDigest !== expectedDraftDigest ||
            current.draftAcceptedOfferVersionId !== terms.id) {
          throw new Error('The saved agreement draft changed or no longer matches the accepted offer.');
        }
        content = { title: current.title, agreementText: current.agreementText,
          roleSchedule: current.roleSchedule as ReturnType<typeof toStage5RoleSchedule> };
        digest = agreementContentDigest(terms.id, content);
        if (digest !== current.draftDigest) throw new Error('The saved agreement draft failed its integrity check.');
      } else {
        const form = parsed!.data;
        const roleSchedule = toStage5RoleSchedule(form);
        if (roleSchedule.startDate !== (terms.startLocalDate ?? terms.startDate?.toISOString().slice(0, 10)) ||
            roleSchedule.roleOffered !== terms.positionTitle || roleSchedule.compensationSalary !== `${terms.salary.toString()} ${terms.currency}` ||
            roleSchedule.workMode !== terms.workMode) throw new Error('The agreement must preserve the accepted offer terms.');
        content = { title: form.title, agreementText: form.agreementText, roleSchedule };
        digest = agreementContentDigest(terms.id, content);
        const draftVersion = (current?.draftVersion ?? 0) + 1;
        agreement = await tx.employmentAgreement.upsert({
          where: { applicationId },
          create: { applicationId, ...content, status: 'Draft', draftVersion, draftDigest: digest, draftAcceptedOfferVersionId: terms.id },
          update: { ...content, status: 'Draft', draftVersion, draftDigest: digest, draftAcceptedOfferVersionId: terms.id },
          include: { activeRevision: true },
        });
      }
      if (!agreement) throw new Error('A valid saved agreement draft is required before release.');
      const latestRelease = await tx.employmentAgreementRevision.findFirst({
        where: { agreementId: agreement.id }, orderBy: { version: 'desc' }, select: { version: true },
      });
      const revision = releasing ? await tx.employmentAgreementRevision.create({
        data: {
          agreementId: agreement.id, acceptedOfferVersionId: terms.id,
          version: Math.max(latestRelease?.version ?? 0, current?.releasedAt ? current.version : 0) + 1,
          ...content, contentDigest: digest, releasedByUserId: adminSession.id,
        },
      }) : null;
      if (revision) await tx.employmentAgreement.update({
        where: { id: agreement.id },
        data: { activeRevisionId: revision.id, version: revision.version, status: 'Released', releasedAt: revision.releasedAt, releasedByAdminEmail: adminSession.email },
      });
      await tx.hiringStage.update({ where: { id: stage5.id }, data: { status: revision ? 'In Progress' : 'Available', unlockedAt: stage5.unlockedAt ?? new Date() } });
      await tx.jobApplication.update({ where: { id: applicationId }, data: { status: 'Agreement Pending', currentStageOrder: 5, version: { increment: 1 } } });
      await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: adminSession.email,
        action: revision ? 'Admin released Stage 5 agreement' : 'Admin saved Stage 5 agreement draft',
        metadata: { agreementRevisionId: revision?.id ?? null, agreementVersion: revision?.version ?? null,
          draftVersion: agreement.draftVersion, draftDigest: agreement.draftDigest } } });
      if (revision) await enqueueHrEmail(tx, { organizationId: adminSession.organizationId, recipient: app.applicant.email,
        template: 'stage-5-agreement-released', subject: 'Your employment agreement is ready for review',
        payload: { applicationReference: app.applicationReference ?? app.applicationId, href: '/track' },
        idempotencyKey: `stage-5-agreement-release:${revision.id}` });
    }, { isolationLevel: 'Serializable' });
    destination = redirectPath(applicationId, releasing ? '?success=stage5_released' : '?success=stage5_draft');
  } catch (error) { if ((error as Error).message === 'NEXT_REDIRECT') throw error; destination = redirectPath(applicationId, '?error=action_failed'); }
  refreshStageReview(applicationId);
  redirect(destination);
}

export async function adminStage5Action(formData: FormData) {
  const applicationId = String(formData.get('applicationDbId') ?? '');
  const action = String(formData.get('action') ?? '');
  const notes = String(formData.get('notes') ?? '').slice(0, 500);
  let destination = redirectPath(applicationId, '?error=action_failed');
  const adminSession = await stageActor(applicationId, 5, formData.get('expectedSubmissionId'));
  if (!adminSession) redirect('/admin/login');
  try {
    const app = await prisma.jobApplication.findUnique({ where: { id: applicationId }, include: { applicant: true, stages: { include: { submissions: { include: { signature: true }, orderBy: { version: 'desc' } } } }, employmentAgreement: true } });
    const stage5 = app?.stages.find((s) => s.stageOrder === 5);
    const stage6 = app?.stages.find((s) => s.stageOrder === 6);
    if (!app) redirect(redirectPath(null, '?error=action_failed'));
    if (app.deletedAt) redirect(redirectPath(applicationId, '?error=restore_before_stage_action'));
    if (!stage5) redirect(redirectPath(applicationId, '?error=missing_stage'));
    const submission = stage5.submissions[0];
    const signature = submission?.signature;
    if (action === 'approve' && (!submission || !signature?.confirmed)) redirect(redirectPath(applicationId, '?error=stage5_missing_submission'));
    await prisma.$transaction(async (tx) => {
      await lockStageDecision(tx, applicationId, adminSession.organizationId);
      await recheckStageActor(tx, applicationId, adminSession);
      if (await repeatedStageDecision(tx, applicationId, 5, action === 'approve', action === 'correction' ? 'correction' : action === 'reject' ? 'reject' : undefined)) redirect(redirectPath(applicationId, '?success=already_approved'));
      const terms = await requireAgreementOffer(tx, { organizationId: adminSession.organizationId, applicationId });
      const signed = await requireSignedAgreementRevision(tx, { organizationId: adminSession.organizationId, applicationId, offerVersionId: terms.id, expectedSubmissionId: submission?.id ?? '' });
      if (signed.stage.status !== 'Under Review' || signed.agreement.status !== 'Submitted') throw new Error('The exact agreement is not awaiting review.');
      if (action === 'approve') {
        await tx.hiringStage.update({ where: { id: stage5.id }, data: { status: 'Approved', approvedAt: new Date() } });
        await tx.stageApproval.create({ data: { stageId: stage5.id, action: 'Approved', adminEmail: adminSession.email, notes, reviewedSubmissionId: signed.submission.id } });
        if (app.employmentAgreement) await tx.employmentAgreement.update({ where: { applicationId }, data: { status: 'Approved', approvedAt: new Date() } });
        if (stage6 && stage6.status === 'Locked') await tx.hiringStage.update({ where: { id: stage6.id }, data: { status: 'Available', unlockedAt: stage6.unlockedAt ?? new Date() } });
        await tx.jobApplication.update({ where: { id: applicationId }, data: { status: 'Onboarding Pending', currentStageOrder: 6 } });
        await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: adminSession.email, action: 'Admin approved Stage 5', metadata: { signatureConfirmed: true } } });
        await tx.auditLog.create({ data: { applicationId, actorType: 'system', action: 'Stage 6 unlocked after Stage 5 approval', metadata: { stage6Status: stage6 ? 'Available' : 'missing' } } });
        const governedOffer = await tx.hrRecruitmentOffer.findFirst({ where: { applicationId, organizationId: adminSession.organizationId, status: 'ACCEPTED' } });
        if (governedOffer) {
          await createApprovedAgreementHandover(tx, { applicationId, organizationId: adminSession.organizationId, actorUserId: adminSession.id });
        } else {
          const vacancy = await tx.hrVacancy.findFirstOrThrow({ where: { id: app.vacancyId!, organizationId: adminSession.organizationId } });
          const primaryOperator = !vacancy.responsibleHrUserId && await hasCurrentPrimaryAdminAuthority(tx,
            { organizationId: adminSession.organizationId, actorUserId: adminSession.id }, 'handover.review');
          if (!vacancy.responsibleHrUserId && !primaryOperator) throw new Error('Assign a named HR person, or have the primary administrator complete onboarding without a vacancy assignment.');
          const hr = vacancy.responsibleHrUserId
            ? await tx.hrUser.findFirstOrThrow({ where: { id: vacancy.responsibleHrUserId, organizationId: adminSession.organizationId, status: 'ACTIVE', deletedAt: null } })
            : await tx.hrUser.findFirstOrThrow({ where: { id: adminSession.id, organizationId: adminSession.organizationId, status: 'ACTIVE', deletedAt: null } });
          await enqueueHrEmail(tx, { organizationId: adminSession.organizationId, recipient: hr.email, template: 'hr-legacy-onboarding-ready', subject: 'Approved employment agreement requires onboarding', payload: { applicationId, href: `/hr/recruitment/${applicationId}` }, idempotencyKey: `legacy-agreement-approved:${applicationId}:${hr.id}` });
        }
      } else if (action === 'correction') {
        const instructions = String(formData.get('candidateInstructions') ?? '').trim().slice(0, 500);
        if (!instructions) throw new Error('Explain how the candidate should correct their signed response.');
        await tx.employmentAgreement.update({ where: { id: signed.agreement.id }, data: { status: 'Correction Requested' } });
        await tx.hiringStage.update({ where: { id: stage5.id }, data: { status: 'Correction Requested',
          metadata: { agreementCorrection: { agreementRevisionId: signed.revision.id, submissionId: signed.submission.id, instructions } } } });
        await tx.stageApproval.create({ data: { stageId: stage5.id, action: 'Correction Requested', adminEmail: adminSession.email, notes,
          reviewedSubmissionId: signed.submission.id, candidateFacingNote: instructions } });
        await tx.jobApplication.update({ where: { id: applicationId }, data: { status: 'Agreement Pending', currentStageOrder: 5 } });
        await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: adminSession.email, action: 'Admin requested Stage 5 correction', metadata: { notesPresent: Boolean(notes) } } });
      } else if (action === 'reject') {
        await tx.hiringStage.update({ where: { id: stage5.id }, data: { status: 'Rejected' } });
        await tx.stageApproval.create({ data: { stageId: stage5.id, action: 'Rejected', adminEmail: adminSession.email, notes, reviewedSubmissionId: signed.submission.id } });
        if (app.employmentAgreement) await tx.employmentAgreement.update({ where: { applicationId }, data: { status: 'Rejected' } });
        await tx.jobApplication.update({ where: { id: applicationId }, data: { status: 'Rejected', currentStageOrder: 5, recruitmentStatus: app.recruitmentStatus ? 'REJECTED' : undefined, version: { increment: 1 } } });
        await recordReviewedStageRejection(tx, app, 5, adminSession.email);
        await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: adminSession.email, action: 'Admin rejected Stage 5', metadata: { notesPresent: Boolean(notes) } } });
      } else throw new Error('Invalid action');
      await enqueueHrEmail(tx, { organizationId: adminSession.organizationId, recipient: app.applicant.email,
        template: action === 'approve' ? 'stage-6-unlocked' : action === 'correction' ? 'stage-5-correction-requested' : 'stage-5-rejected',
        subject: action === 'approve' ? 'Your onboarding is available' : 'An employment agreement update is available',
        payload: { applicationReference: app.applicationReference ?? app.applicationId, href: '/track' },
        idempotencyKey: `stage-5-decision:${signed.submission.id}:${action}` });
    }, { isolationLevel: 'Serializable' });
    destination = redirectPath(applicationId, `?success=${action === 'approve' ? 'stage5_approved' : action === 'correction' ? 'stage5_correction' : 'stage5_rejected'}`);
  } catch (error) { if ((error as Error).message === 'NEXT_REDIRECT') throw error; destination = redirectPath(applicationId, '?error=action_failed'); }
  refreshStageReview(applicationId);
  redirect(destination);
}


export async function adminStage6Action(formData: FormData) {
  const parsed = stage6AdminDecisionSchema.safeParse(Object.fromEntries(formData.entries()));
  const applicationId = String(formData.get('applicationDbId') ?? '');
  let destination = redirectPath(applicationId, '?error=action_failed');
  const adminSession = await stageActor(applicationId, 6, formData.get('expectedSubmissionId'));
  if (!adminSession) redirect('/admin/login');
  if (!parsed.success) redirect(redirectPath(applicationId, '?error=stage6_validation'));
  const { action, notes } = parsed.data;
  try {
    const app = await prisma.jobApplication.findUnique({ where: { id: applicationId }, include: { applicant: true, stages: { include: { submissions: { include: { signature: true }, orderBy: { createdAt: 'desc' } } } } } });
    const stage6 = app?.stages.find((s) => s.stageOrder === 6);
    const stage7 = app?.stages.find((s) => s.stageOrder === 7);
    if (!app) redirect(redirectPath(null, '?error=action_failed'));
    if (app.deletedAt) redirect(redirectPath(applicationId, '?error=restore_before_stage_action'));
    if (!stage6) redirect(redirectPath(applicationId, '?error=missing_stage'));
    const submission = stage6.submissions[0];
    const signature = submission?.signature;
    if (action === 'approve' && (!submission || !signature?.confirmed)) redirect(redirectPath(applicationId, '?error=stage6_missing_submission'));
    await prisma.$transaction(async (tx) => {
      await lockStageDecision(tx, applicationId, adminSession.organizationId);
      await recheckStageActor(tx, applicationId, adminSession);
      if (await repeatedStageDecision(tx, applicationId, 6, action === 'approve', action === 'approve' ? undefined : action)) redirect(redirectPath(applicationId, '?success=already_approved'));
      if (action === 'approve') {
        try {
          await requireApplicationHandoverVerification(tx, { organizationId: adminSession.organizationId, applicationId });
        } catch (error) {
          if (error instanceof HandoverEvidenceBlocked) redirect(redirectPath(applicationId, '?error=stage6_verification_required'));
          throw error;
        }
        await tx.hiringStage.update({ where: { id: stage6.id }, data: { status: 'Approved', approvedAt: new Date() } });
        await tx.stageApproval.create({ data: { stageId: stage6.id, action: 'Approved', adminEmail: adminSession.email, notes, reviewedSubmissionId: adminSession.expectedSubmissionId || null } });
        if (stage7 && stage7.status === 'Locked') await tx.hiringStage.update({ where: { id: stage7.id }, data: { status: 'Available', unlockedAt: stage7.unlockedAt ?? new Date() } });
        await tx.jobApplication.update({ where: { id: applicationId }, data: { status: 'Final Review', currentStageOrder: 7 } });
        await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: adminSession.email, action: 'Admin approved Stage 6', metadata: { signatureConfirmed: true } } });
        await tx.auditLog.create({ data: { applicationId, actorType: 'system', action: 'Stage 7 unlocked after Stage 6 approval', metadata: { stage7Status: stage7 ? 'Available' : 'missing' } } });
      } else if (action === 'correction') {
        await tx.hiringStage.update({ where: { id: stage6.id }, data: { status: 'Correction Requested' } });
        await tx.stageApproval.create({ data: { stageId: stage6.id, action: 'Correction Requested', adminEmail: adminSession.email, notes } });
        await tx.jobApplication.update({ where: { id: applicationId }, data: { status: 'Onboarding Pending', currentStageOrder: 6 } });
        await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: adminSession.email, action: 'Admin requested Stage 6 correction', metadata: { notesPresent: Boolean(notes) } } });
      } else {
        await tx.hiringStage.update({ where: { id: stage6.id }, data: { status: 'Rejected' } });
        await tx.stageApproval.create({ data: { stageId: stage6.id, action: 'Rejected', adminEmail: adminSession.email, notes } });
        await tx.jobApplication.update({ where: { id: applicationId }, data: { status: 'Rejected', currentStageOrder: 6, recruitmentStatus: app.recruitmentStatus ? 'REJECTED' : undefined, version: { increment: 1 } } });
        await recordReviewedStageRejection(tx, app, 6, adminSession.email);
        await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: adminSession.email, action: 'Admin rejected Stage 6', metadata: { notesPresent: Boolean(notes) } } });
      }
    });
    const template = action === 'approve' ? ['stage-7-unlocked', stage7UnlockedEmail] as const : action === 'correction' ? ['stage-6-correction-requested', stage6CorrectionRequestedEmail] as const : ['stage-6-rejected', stage6RejectedEmail] as const;
    const email = await safeSendEmail({ applicationId, template: template[0], ...template[1]({ applicationId: app.applicationId, candidateName: app.applicant.fullName }) });
    destination = redirectPath(applicationId, `?success=${action === 'approve' ? 'stage6_approved' : action === 'correction' ? 'stage6_correction' : 'stage6_rejected'}${email.status === 'sent' ? '' : '&warning=email_failed'}`);
  } catch (error) { if ((error as Error).message === 'NEXT_REDIRECT') throw error; destination = redirectPath(applicationId, '?error=action_failed'); }
  refreshStageReview(applicationId);
  redirect(destination);
}


export async function adminStage7Action(formData: FormData) {
  const parsed = stage7AdminDecisionSchema.safeParse(Object.fromEntries(formData.entries()));
  const applicationId = String(formData.get('applicationDbId') ?? '');
  let destination = redirectPath(applicationId, '?error=action_failed');
  const adminSession = await stageActor(applicationId, 7, formData.get('expectedSubmissionId'));
  if (!adminSession) redirect('/admin/login');
  if (!parsed.success) redirect(redirectPath(applicationId, '?error=stage7_validation'));
  const { action, notes } = parsed.data;
  try {
    const app = await prisma.jobApplication.findUnique({ where: { id: applicationId }, include: { applicant: true, stages: { include: { submissions: { include: { signature: true }, orderBy: { createdAt: 'desc' } } } } } });
    const stage7 = app?.stages.find((s) => s.stageOrder === 7);
    const stage8 = app?.stages.find((s) => s.stageOrder === 8);
    if (!app) redirect(redirectPath(null, '?error=action_failed'));
    if (app.deletedAt) redirect(redirectPath(applicationId, '?error=restore_before_stage_action'));
    if (!stage7) redirect(redirectPath(applicationId, '?error=missing_stage'));
    const submission = stage7.submissions[0];
    const signature = submission?.signature;
    if (action === 'approve' && (!submission || !signature?.confirmed)) redirect(redirectPath(applicationId, '?error=stage7_missing_submission'));
    await prisma.$transaction(async (tx) => {
      await lockStageDecision(tx, applicationId, adminSession.organizationId);
      await recheckStageActor(tx, applicationId, adminSession);
      if (await repeatedStageDecision(tx, applicationId, 7, action === 'approve', action === 'approve' ? undefined : action)) redirect(redirectPath(applicationId, '?success=already_approved'));
      if (action === 'approve') {
        try {
          await requireApplicationHandoverVerification(tx, { organizationId: adminSession.organizationId, applicationId });
        } catch (error) {
          if (error instanceof HandoverEvidenceBlocked) redirect(redirectPath(applicationId, '?error=stage7_verification_required'));
          throw error;
        }
        await tx.hiringStage.update({ where: { id: stage7.id }, data: { status: 'Approved', approvedAt: new Date() } });
        await tx.stageApproval.create({ data: { stageId: stage7.id, action: 'Approved', adminEmail: adminSession.email, notes, reviewedSubmissionId: adminSession.expectedSubmissionId || null } });
        if (stage8 && stage8.status === 'Locked') await tx.hiringStage.update({ where: { id: stage8.id }, data: { status: 'Available', unlockedAt: stage8.unlockedAt ?? new Date() } });
        await tx.jobApplication.update({ where: { id: applicationId }, data: { status: 'Final Review', currentStageOrder: 8 } });
        await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: adminSession.email, action: 'Admin approved Stage 7', metadata: { signatureConfirmed: true, acknowledgementVersion: 1 } } });
        await tx.auditLog.create({ data: { applicationId, actorType: 'system', action: 'Stage 8 unlocked after Stage 7 approval', metadata: { stage8Status: stage8 ? 'Available' : 'missing' } } });
      } else if (action === 'correction') {
        await tx.hiringStage.update({ where: { id: stage7.id }, data: { status: 'Correction Requested' } });
        await tx.stageApproval.create({ data: { stageId: stage7.id, action: 'Correction Requested', adminEmail: adminSession.email, notes } });
        await tx.jobApplication.update({ where: { id: applicationId }, data: { status: 'Final Review', currentStageOrder: 7 } });
        await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: adminSession.email, action: 'Admin requested Stage 7 correction', metadata: { notesPresent: Boolean(notes) } } });
      } else {
        await tx.hiringStage.update({ where: { id: stage7.id }, data: { status: 'Rejected' } });
        await tx.stageApproval.create({ data: { stageId: stage7.id, action: 'Rejected', adminEmail: adminSession.email, notes } });
        await tx.jobApplication.update({ where: { id: applicationId }, data: { status: 'Rejected', currentStageOrder: 7, recruitmentStatus: app.recruitmentStatus ? 'REJECTED' : undefined, version: { increment: 1 } } });
        await recordReviewedStageRejection(tx, app, 7, adminSession.email);
        await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: adminSession.email, action: 'Admin rejected Stage 7', metadata: { notesPresent: Boolean(notes) } } });
      }
    });
    const template = action === 'approve' ? ['stage-8-unlocked', stage8UnlockedEmail] as const : action === 'correction' ? ['stage-7-correction-requested', stage7CorrectionRequestedEmail] as const : ['stage-7-rejected', stage7RejectedEmail] as const;
    const email = await safeSendEmail({ applicationId, template: template[0], ...template[1]({ applicationId: app.applicationId, candidateName: app.applicant.fullName }) });
    destination = redirectPath(applicationId, `?success=${action === 'approve' ? 'stage7_approved' : action === 'correction' ? 'stage7_correction' : 'stage7_rejected'}${email.status === 'sent' ? '' : '&warning=email_failed'}`);
  } catch (error) { if ((error as Error).message === 'NEXT_REDIRECT') throw error; destination = redirectPath(applicationId, '?error=action_failed'); }
  refreshStageReview(applicationId);
  redirect(destination);
}


export async function adminStage8Action(formData: FormData) {
  let failurePhase = 'load';
  const parsed = stage8AdminFinalDecisionSchema.safeParse(Object.fromEntries(formData.entries()));
  const applicationId = String(formData.get('applicationDbId') ?? '');
  let destination = redirectPath(applicationId, '?error=action_failed');
  const adminSession = await stageActor(applicationId, 8);
  if (!adminSession) redirect('/admin/login');
  if (!parsed.success) redirect(redirectPath(applicationId, '?error=stage8_validation'));
  const { action, finalHrNotes, candidateFacingNote } = parsed.data;
  try {
    failurePhase = 'transaction_authority';
    const reviewer = { organizationId: adminSession.organizationId, applicationId, actorUserId: adminSession.id };
    const expectedSubmissionId = formData.get('expectedSubmissionId');
    await prisma.$transaction(async (tx) => {
      await lockFinalHiringCase(tx, reviewer);
      await recheckStageActor(tx, applicationId, adminSession);
      await requirePrimaryFinalHiringAuthority(tx, reviewer);
      const app = await tx.jobApplication.findFirstOrThrow({
        where: { id: applicationId, organizationId: reviewer.organizationId, deletedAt: null },
        include: { applicant: true, stages: { where: { stageOrder: 8 }, include: {
          submissions: { orderBy: { version: 'desc' }, take: 1 },
        } } },
      });
      const stage8 = app.stages[0];
      if (!stage8 || !app.vacancyId) throw new FinalHiringBlocked('A scoped vacancy and final stage are required.');
      const committed = await tx.hrPreHireConversion.findFirst({ where: {
        organizationId: reviewer.organizationId, applicationId, finalHrApprovalId: { not: null },
      } });
      if (action === 'finalize' && committed) redirect(redirectPath(applicationId, '?success=already_approved'));
      if (app.status !== 'Final Review' || app.currentStageOrder !== 8 || !['Available', 'Correction Requested'].includes(stage8.status)) {
        throw new FinalHiringBlocked('This application is no longer open for final review.');
      }
      if ((stage8.submissions[0]?.id ?? '') !== (expectedSubmissionId ?? '')) {
        redirect(redirectPath(applicationId, '?error=stage_submission_changed'));
      }
      if (await repeatedStageDecision(tx, applicationId, 8, action === 'finalize', action === 'finalize' ? undefined : action)) redirect(redirectPath(applicationId, '?success=already_approved'));
      let decisionId: string;
      if (action === 'finalize') {
        const snapshot = await finalHiringSnapshot(tx, reviewer);
        if (formData.get('expectedHiringEvidenceDigest') !== snapshot.evidenceDigest) {
          redirect(redirectPath(applicationId, '?error=stage_submission_changed'));
        }
        failurePhase = 'save_final_checklist';
        const version = await nextSubmissionVersion(tx, stage8.id);
        const finalSubmission = await tx.stageSubmission.create({ data: { stageId: stage8.id, version, payload: toStage8ChecklistPayload(parsed.data), status: 'Approved', submittedAt: new Date() } });
        const finalDecision = await recordPrimaryHiringDecision(tx, reviewer, finalSubmission.id, snapshot);
        await tx.hiringStage.update({ where: { id: stage8.id }, data: { status: 'Approved', approvedAt: new Date(), submittedAt: stage8.submittedAt ?? new Date() } });
        const decision = await tx.stageApproval.create({ data: { stageId: stage8.id, action: 'Approved', adminEmail: adminSession.email,
          reviewedSubmissionId: finalSubmission.id, notes: finalHrNotes || null, candidateFacingNote: candidateFacingNote || null } });
        decisionId = decision.id;
        await tx.jobApplication.update({ where: { id: applicationId }, data: { status: 'Hired', currentStageOrder: 8 } });
        const hrOrganization = app.organizationId ? await tx.hrOrganization.findUnique({ where: { id: app.organizationId }, select: { id: true } }) : null;
        if (!hrOrganization) throw new FinalHiringBlocked('The scoped hiring organization is unavailable.');
        {
          failurePhase = 'create_linked_employee';
          const acceptedPlacement = await tx.hrRecruitmentOffer.findFirst({
            where: { organizationId: reviewer.organizationId, applicationId, status: 'ACCEPTED' },
            select: { acceptedVersion: { select: { departmentId: true, jobPositionId: true } } },
          });
          const nameParts = app.applicant.fullName.trim().split(/\s+/);
          const existingEmployee = await tx.hrEmployee.findUnique({ where: { recruitmentApplicationId: app.id } });
          const year = new Date().getUTCFullYear();
          const sequence = existingEmployee ? null : await tx.hrEmployeeNumberSequence.upsert({
            where: { organizationId_year: { organizationId: hrOrganization.id, year } },
            update: { lastValue: { increment: 1 } },
            create: { organizationId: hrOrganization.id, year, lastValue: 1 },
          });
          const generatedEmployeeNumber = existingEmployee?.employeeNumber ?? `ZA-EMP-${year}-${String(sequence!.lastValue).padStart(4, '0')}`;
          const employee = existingEmployee ?? await tx.hrEmployee.create({
            data: {
              organizationId: hrOrganization.id,
              departmentId: acceptedPlacement?.acceptedVersion?.departmentId ?? null,
              jobPositionId: acceptedPlacement?.acceptedVersion?.jobPositionId ?? null,
              recruitmentApplicationId: app.id,
              employeeNumber: generatedEmployeeNumber,
              legalFirstName: app.applicant.firstName || nameParts[0] || 'Pending',
              middleName: app.applicant.middleInitial || (nameParts.length > 2 ? nameParts.slice(1, -1).join(' ') : null),
              lastName: app.applicant.lastName || nameParts.at(-1) || 'Pending',
              personalEmail: app.applicant.email.trim().toLowerCase(),
              phone: app.applicant.phoneE164 || app.applicant.phone,
              employmentStatus: 'DRAFT',
            },
          });
          if (!existingEmployee) await tx.hrAuditEvent.create({ data: { organizationId: hrOrganization.id, actorRole: 'LEGACY_RECRUITMENT_ADMIN', entityType: 'HrEmployee', entityId: employee.id, action: 'hr.employee.created_from_recruitment', newValues: { recruitmentApplicationId: app.id, employeeNumber: generatedEmployeeNumber, status: 'DRAFT' }, reason: 'Final recruitment approval', correlationId: `recruitment:${app.id}` } });
          failurePhase = 'reviewed_completion';
          await completeReviewedRecruitment(tx, reviewer, step => { failurePhase = step; }, {
            finalHrApprovalId: finalDecision.id,
          });
        }
        failurePhase = 'final_audit';
        await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: adminSession.email, action: 'Admin finalized Stage 8', metadata: { checklistConfirmed: true, checklistItemCount: stage8ChecklistKeys.length, finalHrApprovalId: finalDecision.id, finalHrNotesPresent: Boolean(finalHrNotes), candidateFacingNotePresent: Boolean(candidateFacingNote) } } });
        await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: adminSession.email, action: 'Final HR checklist confirmed', metadata: { checklistVersion: 2, confirmedItemCount: stage8ChecklistKeys.length } } });
        await tx.auditLog.create({ data: { applicationId, actorType: 'system', action: 'Hiring workflow completed', metadata: { finalStageOrder: 8, applicationStatus: 'Hired' } } });
      } else if (action === 'correction') {
        await tx.hiringStage.update({ where: { id: stage8.id }, data: { status: 'Correction Requested' } });
        const decision = await tx.stageApproval.create({ data: { stageId: stage8.id, action: 'Correction Requested', adminEmail: adminSession.email, notes: finalHrNotes || null, candidateFacingNote: candidateFacingNote || null } });
        decisionId = decision.id;
        await tx.jobApplication.update({ where: { id: applicationId }, data: { status: 'Final Review', recruitmentStatus: 'FINAL_REVIEW', currentStageOrder: 8, version: { increment: 1 } } });
        await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: adminSession.email, action: 'Admin requested Stage 8 correction', metadata: { notesPresent: Boolean(finalHrNotes), candidateFacingNotePresent: Boolean(candidateFacingNote) } } });
      } else {
        await tx.hiringStage.update({ where: { id: stage8.id }, data: { status: 'Rejected' } });
        const decision = await tx.stageApproval.create({ data: { stageId: stage8.id, action: 'Rejected', adminEmail: adminSession.email, notes: finalHrNotes || null, candidateFacingNote: candidateFacingNote || null } });
        decisionId = decision.id;
        await tx.jobApplication.update({ where: { id: applicationId }, data: { status: 'Rejected', recruitmentStatus: 'REJECTED', currentStageOrder: 8, version: { increment: 1 } } });
        await tx.hrApplicationReviewTask.updateMany({ where: { organizationId: reviewer.organizationId, applicationId, status: { in: ['OPEN', 'WAITING_ON_CANDIDATE'] } }, data: { status: 'CANCELLED', completedAt: new Date() } });
        await tx.hrApplicationStageHistory.create({ data: { organizationId: reviewer.organizationId, applicationId,
          previousState: app.recruitmentStatus ?? app.status, newState: 'REJECTED', actorId: adminSession.id, actorType: 'PRIMARY_ADMIN',
          reason: 'Rejected at Stage 8 final review', source: 'STAGE8_FINAL_DECISION', correlationId: decision.id,
          metadata: { stageOrder: 8, decisionId: decision.id, applicationVersion: app.version + 1 } } });
        await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: adminSession.email, action: 'Admin rejected Stage 8', metadata: { notesPresent: Boolean(finalHrNotes), candidateFacingNotePresent: Boolean(candidateFacingNote) } } });
      }
      const notice = action === 'finalize' ? { template: 'hr-recruitment-finalized', title: 'Final hiring review complete' }
        : action === 'correction' ? { template: 'hr-recruitment-final-correction', title: 'Action requested on your application' }
          : { template: 'hr-recruitment-final-rejected', title: 'An update on your application' };
      await enqueueHrEmail(tx, {
        organizationId: reviewer.organizationId, recipient: app.applicant.email, template: notice.template,
        subject: notice.title, payload: { href: '/track', applicationId, applicationVersion: app.version + 1 },
        idempotencyKey: `final-recruitment-decision:${decisionId}`, recruitmentContext: true,
      });
    }, { isolationLevel: 'Serializable' });
    destination = redirectPath(applicationId, `?success=${action === 'finalize' ? 'stage8_finalized' : action === 'correction' ? 'stage8_correction' : 'stage8_rejected'}`);
  } catch (error) {
    if ((error as Error).message === 'NEXT_REDIRECT') throw error;
    console.error('stage8ActionFailure', { phase: failurePhase, ...finalizationFailure(error) });
    const conflict = error as { code?: string; meta?: { code?: string } };
    if (conflict.code === 'P2034' || conflict.code === 'P2002' ||
        (conflict.code === 'P2010' && ['40001', '40P01', '55P03'].includes(conflict.meta?.code ?? ''))) {
      const previous = await prisma.$transaction(async (tx) => {
        await assertRecruitmentStageAccess(tx, { applicationId, stage: 8, organizationId: adminSession.organizationId, actorUserId: adminSession.id });
        return tx.hrPreHireConversion.findFirst({ where: {
          organizationId: adminSession.organizationId, applicationId,
          finalHrApprovalId: { not: null },
        }, select: { id: true } });
      }).catch(() => null);
      destination = redirectPath(applicationId, previous ? '?success=already_approved' : '?error=stage_submission_changed');
    } else {
      destination = redirectPath(applicationId, error instanceof FinalHiringBlocked ? '?error=stage8_final_review_blocked' : '?error=action_failed');
    }
  }
  refreshStageReview(applicationId);
  redirect(destination);
}

export async function adminStage8ReopenAction(formData: FormData) {
  const applicationId = String(formData.get('applicationDbId') ?? '');
  const reason = String(formData.get('reason') ?? '').trim().replace(/\s+/g, ' ').slice(0, 1000);
  if (!applicationId || reason.length < 10) redirect(redirectPath(applicationId, '?error=stage8_reopen_reason'));
  const auth = await requireAuthenticatedUser();
  try {
    const correlationId = randomUUID();
    await prisma.$transaction(async tx => {
      const scope = { organizationId: auth.user.organizationId, applicationId, actorUserId: auth.user.id };
      await lockFinalHiringCase(tx, scope);
      await requirePrimaryFinalHiringAuthority(tx, scope);
      const app = await tx.jobApplication.findFirstOrThrow({ where: { id: applicationId, organizationId: auth.user.organizationId, deletedAt: null },
        include: { applicant: true, stages: { where: { stageOrder: 8 }, select: { id: true, status: true } }, hrEmployee: true } });
      const stage8 = app.stages[0];
      if (!stage8 || app.status !== 'Rejected' || app.recruitmentStatus !== 'REJECTED' || app.currentStageOrder !== 8 ||
          stage8.status !== 'Rejected' || app.hrEmployee || ['WITHDRAWN', 'HIRED'].includes(app.recruitmentStatus ?? '')) {
        throw new FinalHiringBlocked('Only an active, rejected Stage 8 application can be reopened.');
      }
      const [conversion, vacancy, activeConflict] = await Promise.all([
        tx.hrPreHireConversion.findFirst({ where: { applicationId, organizationId: auth.user.organizationId }, select: { id: true } }),
        app.vacancyId ? tx.hrVacancy.findFirst({ where: { id: app.vacancyId, organizationId: auth.user.organizationId }, select: { id: true, status: true, filledOpenings: true, numberOfOpenings: true, applicationLimit: true, hiringTeamId: true, applicationDeadline: true } }) : null,
        tx.jobApplication.findFirst({ where: { organizationId: auth.user.organizationId, applicantId: app.applicantId, id: { not: app.id }, deletedAt: null,
          status: { notIn: ['Rejected', 'Withdrawn', 'Hired'] } }, select: { id: true } }),
      ]);
      if (conversion || !vacancy || vacancy.status !== 'OPEN' || vacancy.filledOpenings >= vacancy.numberOfOpenings ||
          (vacancy.applicationDeadline && vacancy.applicationDeadline <= new Date()) || activeConflict) {
        throw new FinalHiringBlocked('The application has a conversion, a conflicting active application, or its vacancy is no longer available.');
      }
      const nextVersion = app.version + 1;
      const stageUpdate = await tx.hiringStage.updateMany({ where: { id: stage8.id, applicationId, status: 'Rejected' },
        data: { status: 'Available', unlockedAt: new Date() } });
      if (stageUpdate.count !== 1) throw new FinalHiringBlocked('Stage 8 changed before reopening. Reload and retry.');
      const appUpdate = await tx.jobApplication.updateMany({ where: { id: app.id, organizationId: auth.user.organizationId,
        version: app.version, status: 'Rejected', currentStageOrder: 8, deletedAt: null }, data: {
        status: 'Final Review', recruitmentStatus: 'FINAL_REVIEW', currentStageOrder: 8, version: { increment: 1 },
      } });
      if (appUpdate.count !== 1) throw new FinalHiringBlocked('The application changed before reopening. Reload and retry.');
      const decision = await tx.stageApproval.create({ data: { stageId: stage8.id, action: 'Reopened', adminEmail: auth.user.email,
        notes: reason } });
      await tx.hrApplicationReviewTask.create({ data: { organizationId: auth.user.organizationId, applicationId,
        hiringTeamId: vacancy.hiringTeamId, ownerUserId: auth.user.id,
        idempotencyKey: `stage8-reopen:${applicationId}:${nextVersion}` } });
      await tx.hrApplicationStageHistory.create({ data: { organizationId: auth.user.organizationId, applicationId,
        previousState: 'REJECTED', newState: 'FINAL_REVIEW', actorId: auth.user.id, actorType: 'PRIMARY_ADMIN',
        reason, source: 'STAGE8_REOPEN', correlationId, metadata: { stageOrder: 8, decisionId: decision.id, previousVersion: app.version, newVersion: nextVersion } } });
      await tx.hrAuditEvent.create({ data: { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: 'PRIMARY_ADMIN',
        entityType: 'JobApplication', entityId: applicationId, action: 'hr.recruitment.stage8.reopened',
        previousValues: { status: app.status, recruitmentStatus: app.recruitmentStatus, currentStageOrder: app.currentStageOrder, version: app.version },
        newValues: { status: 'Final Review', recruitmentStatus: 'FINAL_REVIEW', currentStageOrder: 8, version: nextVersion, decisionId: decision.id },
        reason, correlationId } });
      const position = await tx.hrRecruitmentOffer.findFirst({ where: { applicationId, organizationId: auth.user.organizationId, status: 'ACCEPTED' },
        select: { acceptedVersion: true } });
      await enqueueHrEmail(tx, { organizationId: auth.user.organizationId, recipient: app.applicant.email,
        template: 'hr-application-reopened', subject: 'Application Reopened – Zentric Analytics', recruitmentContext: true,
        payload: { href: '/track', applicationId, applicationVersion: nextVersion,
          candidateFirstName: app.applicant.firstName, positionTitle: position?.acceptedVersion?.jobPositionNameSnapshot ?? position?.acceptedVersion?.positionTitle ?? app.roleAppliedFor },
        idempotencyKey: `stage8-reopened:${applicationId}:${nextVersion}` });
    }, { isolationLevel: 'Serializable' });
  } catch (error) {
    if ((error as { code?: string }).code === 'NEXT_REDIRECT') throw error;
    redirect(redirectPath(applicationId, error instanceof FinalHiringBlocked ? '?error=stage8_reopen_blocked' : '?error=stage8_reopen_failed'));
  }
  revalidatePath(`/admin/applications/${applicationId}`);
  redirect(redirectPath(applicationId, '?success=stage8_reopened'));
}
