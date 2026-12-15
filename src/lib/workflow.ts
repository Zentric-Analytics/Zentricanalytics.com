import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { stages, generateApplicationId, parseStage3Metadata } from './hiring';
import { isCurrentRecruitmentStage } from './hr/recruitment/stage-review';
import { recordReviewedStageRejection, syncApprovedRecruitmentStage } from './hr/recruitment/stage-status';
import { stageTwoCorrectionSchema, type StageOneCorrection } from './hr/recruitment/candidate-corrections';
import { stage2CorrectionSubject } from './email-templates';
import { hasStage3InstructionResponse } from './candidate-submission';
import { requireCurrentScreeningResolution } from './hr/recruitment/screening-progress';
import { enqueueHrEmail } from './hr/notifications/outbox';
import { requireCurrentStage2IdentityVerification } from './hr/recruitment/stage2-identity';

export class StageActionError extends Error {
  constructor(public code: 'missing_application' | 'missing_stage' | 'action_failed' | 'review_not_ready', message: string) { super(message); this.name = 'StageActionError'; }
}
export function stageDecisionIsRepeat(app: Parameters<typeof isCurrentRecruitmentStage>[0], stage: { stageOrder: number; status: string }, approving: boolean) {
  if (['Rejected', 'Withdrawn'].includes(app.status)) throw new StageActionError('action_failed', 'This application is closed.');
  if (approving && ['Approved', 'Completed'].includes(stage.status)) return true;
  if (!isCurrentRecruitmentStage(app, stage.stageOrder) || ['Approved', 'Completed', 'Locked'].includes(stage.status)) {
    throw new StageActionError('review_not_ready', 'This stage is closed; historical decisions cannot regress the application.');
  }
  return false;
}

export async function nextApplicationId(tx: Prisma.TransactionClient | typeof prisma = prisma, date = new Date()) {
  const year = date.getUTCFullYear();
  const sequence = await tx.applicationSequence.upsert({ where: { year }, create: { year, nextValue: 2 }, update: { nextValue: { increment: 1 } } });
  return generateApplicationId(sequence.nextValue - 1, date);
}

export async function createApplicationWithRetry<T>(create: (applicationId: string) => Promise<T>, date = new Date(), attempts = 3) {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const applicationId = await nextApplicationId(prisma, date);
    try { return await create(applicationId); } catch (error) { lastError = error; if (!(typeof error === 'object' && error && 'code' in error && error.code === 'P2002')) throw error; }
  }
  throw lastError;
}

export async function createStageRows(applicationId: string, tx: Prisma.TransactionClient | typeof prisma = prisma) {
  await tx.hiringStage.createMany({ data: stages.map((stage) => ({ applicationId, stageKey: stage.key, stageOrder: stage.order, title: stage.title, status: stage.order === 1 ? 'Under Review' : 'Locked', unlockedAt: stage.order === 1 ? new Date() : null })) });
}

export async function approveStage1(applicationId: string, adminEmail: string, notes?: string, authorize?: (tx: Prisma.TransactionClient) => Promise<unknown>) {
  return prisma.$transaction(async (tx) => {
    await authorize?.(tx);
    const app = await tx.jobApplication.findUnique({ where: { id: applicationId }, include: { applicant: { select: { email: true } } } });
    if (!app) throw new StageActionError('missing_application', 'Application not found.');
    const [stage1, stage2] = await Promise.all([
      tx.hiringStage.findFirst({ where: { applicationId, stageOrder: 1 } }),
      tx.hiringStage.findFirst({ where: { applicationId, stageOrder: 2 } }),
    ]);
    if (!stage1 || !stage2) throw new StageActionError('missing_stage', 'Required stage row is missing.');
    const alreadyApproved = stageDecisionIsRepeat(app, stage1, true);
    if (alreadyApproved) return { alreadyApproved, stage1Found: true, stage2Found: true, previousStage1Status: stage1.status };
    if (stage1.status !== 'Under Review') throw new StageActionError('review_not_ready', 'Wait for the requested Stage 1 correction before approval.');
    await syncApprovedRecruitmentStage(tx, app, 1, adminEmail);
    if (!alreadyApproved) await tx.hiringStage.update({ where: { id: stage1.id }, data: { status: 'Approved', approvedAt: new Date() } });
    if (stage2.status === 'Locked') await tx.hiringStage.update({ where: { id: stage2.id }, data: { status: 'Available', unlockedAt: stage2.unlockedAt ?? new Date() } });
    await tx.jobApplication.update({ where: { id: applicationId }, data: { status: 'Candidate Information Required', currentStageOrder: 2 } });
    const reviewed = await tx.stageSubmission.findFirst({ where: { stageId: stage1.id }, orderBy: { version: 'desc' }, select: { id: true } });
    if (!alreadyApproved) await tx.stageApproval.create({ data: { stageId: stage1.id, action: 'Approved', adminEmail, notes, reviewedSubmissionId: reviewed?.id } });
    if (app.organizationId) await tx.hrApplicationReviewTask.updateMany({
      where: { organizationId: app.organizationId, applicationId, status: 'OPEN' },
      data: { status: 'COMPLETED', completedAt: new Date() },
    });
    if (app.organizationId) await enqueueHrEmail(tx, { organizationId: app.organizationId,
      recipient: app.applicant.email, template: 'stage-2-unlocked', subject: 'Your next application step is available',
      payload: { href: '/track', applicationReference: app.applicationReference ?? app.applicationId },
      idempotencyKey: `stage-1-approved:${applicationId}:${reviewed?.id ?? 'legacy'}` });
    await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: adminEmail, action: alreadyApproved ? 'Admin approval skipped; Stage 1 already approved' : 'Admin approved Stage 1', metadata: { alreadyApproved } } });
    return { alreadyApproved, stage1Found: true, stage2Found: true, previousStage1Status: stage1.status };
  }, { isolationLevel: 'Serializable' });
}

export async function recordAdminStage1Action(applicationId: string, action: 'Rejected' | 'Correction Requested', adminEmail: string, notes?: string, authorize?: (tx: Prisma.TransactionClient) => Promise<unknown>, correction?: StageOneCorrection) {
  return prisma.$transaction(async (tx) => {
    await authorize?.(tx);
    const app = await tx.jobApplication.findUnique({ where: { id: applicationId }, include: { applicant: { select: { email: true } } } });
    if (!app) throw new StageActionError('missing_application', 'Application not found.');
    const stage1 = await tx.hiringStage.findFirst({ where: { applicationId, stageOrder: 1 } });
    if (!stage1) throw new StageActionError('missing_stage', 'Stage 1 row is missing.');
    const alreadySameStatus = stage1.status === action;
    if (alreadySameStatus) return { alreadySameStatus, stage1Found: true, stage2Found: null, previousStage1Status: stage1.status };
    stageDecisionIsRepeat(app, stage1, false);
    if (!['Under Review', 'Submitted'].includes(stage1.status)) throw new StageActionError('review_not_ready', 'The current candidate submission is not ready for review.');
    const reviewed = await tx.stageSubmission.findFirst({ where: { stageId: stage1.id }, orderBy: { version: 'desc' }, select: { id: true } });
    if (action === 'Correction Requested' && (!correction || !reviewed || correction.submissionId !== reviewed.id)) {
      throw new StageActionError('action_failed', 'Current evidence and candidate correction instructions are required.');
    }
    await tx.hiringStage.update({ where: { id: stage1.id }, data: { status: action,
      metadata: correction ? { stageOneCorrection: correction } : undefined } });
    await tx.jobApplication.update({ where: { id: applicationId }, data: { status: action,
      recruitmentStatus: app.recruitmentStatus ? (action === 'Rejected' ? 'REJECTED' : 'INFORMATION_REQUESTED') : undefined,
      version: { increment: 1 } } });
    await tx.stageApproval.create({ data: { stageId: stage1.id, action, adminEmail, notes,
      reviewedSubmissionId: reviewed?.id, candidateFacingNote: correction?.instructions } });
    if (app.organizationId) await tx.hrApplicationReviewTask.updateMany({
      where: { organizationId: app.organizationId, applicationId, status: 'OPEN' },
      data: { status: action === 'Rejected' ? 'COMPLETED' : 'WAITING_ON_CANDIDATE', completedAt: action === 'Rejected' ? new Date() : null },
    });
    if (app.organizationId) await enqueueHrEmail(tx, { organizationId: app.organizationId,
      recipient: app.applicant.email, template: action === 'Rejected' ? 'application-rejected' : 'correction-requested',
      subject: 'An update is available for your application',
      payload: { href: '/track', applicationReference: app.applicationReference ?? app.applicationId },
      idempotencyKey: `stage-1-decision:${applicationId}:${reviewed?.id ?? 'legacy'}:${action}` });
    if (action === 'Rejected') await recordReviewedStageRejection(tx, app, 1, adminEmail);
    await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: adminEmail, action: action === 'Rejected' ? 'Admin rejected Stage 1' : 'Admin requested correction', metadata: { alreadySameStatus } } });
    return { alreadySameStatus, stage1Found: true, stage2Found: null, previousStage1Status: stage1.status };
  });
}

export async function approveStage2(applicationId: string, adminEmail: string, notes?: string, authorize?: (tx: Prisma.TransactionClient) => Promise<unknown>) {
  return prisma.$transaction(async (tx) => {
    await authorize?.(tx);
    const app = await tx.jobApplication.findUnique({ where: { id: applicationId } });
    if (!app || app.deletedAt) throw new StageActionError('missing_application', 'Application not found.');
    const [stage2, stage3] = await Promise.all([
      tx.hiringStage.findFirst({ where: { applicationId, stageOrder: 2 } }),
      tx.hiringStage.findFirst({ where: { applicationId, stageOrder: 3 } }),
    ]);
    if (!stage2 || !stage3) throw new StageActionError('missing_stage', 'Required stage row is missing.');
    const alreadyApproved = stageDecisionIsRepeat(app, stage2, true);
    if (alreadyApproved) return { alreadyApproved, stage2Found: true, stage3Found: true, previousStage2Status: stage2.status };
    if (!['Under Review', 'Submitted'].includes(stage2.status)) throw new StageActionError('review_not_ready', 'The current candidate submission is not ready for review.');
    if (!app.organizationId) throw new StageActionError('missing_application', 'The recruitment organization is unavailable.');
    await requireCurrentStage2IdentityVerification(tx, { organizationId: app.organizationId, applicationId });
    await syncApprovedRecruitmentStage(tx, app, 2, adminEmail);
    if (!alreadyApproved) await tx.hiringStage.update({ where: { id: stage2.id }, data: { status: 'Approved', approvedAt: new Date() } });
    if (stage3.status === 'Locked') await tx.hiringStage.update({ where: { id: stage3.id }, data: { status: 'Available', unlockedAt: stage3.unlockedAt ?? new Date() } });
    await tx.jobApplication.update({ where: { id: applicationId }, data: { status: 'Screening', currentStageOrder: 3 } });
    const reviewed = await tx.stageSubmission.findFirst({ where: { stageId: stage2.id }, orderBy: { version: 'desc' }, select: { id: true } });
    if (!alreadyApproved) await tx.stageApproval.create({ data: { stageId: stage2.id, action: 'Approved', adminEmail, notes, reviewedSubmissionId: reviewed?.id } });
    await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: adminEmail, action: alreadyApproved ? 'Admin approval skipped; Stage 2 already approved' : 'Admin approved Stage 2', metadata: { alreadyApproved } } });
    return { alreadyApproved, stage2Found: true, stage3Found: true, previousStage2Status: stage2.status };
  }, { isolationLevel: 'Serializable' });
}

export async function recordAdminStage2Action(applicationId: string, action: 'Rejected' | 'Correction Requested', adminEmail: string, notes?: string, authorize?: (tx: Prisma.TransactionClient) => Promise<unknown>,
  review?: { submissionId: string | null; instructions?: FormDataEntryValue | null }) {
  return prisma.$transaction(async (tx) => {
    await authorize?.(tx);
    const app = await tx.jobApplication.findUnique({ where: { id: applicationId }, include: { applicant: { select: { email: true } } } });
    if (!app || app.deletedAt) throw new StageActionError('missing_application', 'Application not found.');
    const stage2 = await tx.hiringStage.findFirst({ where: { applicationId, stageOrder: 2 } });
    if (!stage2) throw new StageActionError('missing_stage', 'Stage 2 row is missing.');
    const alreadySameStatus = stage2.status === action;
    if (alreadySameStatus) return { alreadySameStatus, stage2Found: true, previousStage2Status: stage2.status };
    stageDecisionIsRepeat(app, stage2, false);
    if (!['Under Review', 'Submitted'].includes(stage2.status)) throw new StageActionError('review_not_ready', 'The current candidate submission is not ready for review.');
    const reviewed = await tx.stageSubmission.findFirst({
      where: { stageId: stage2.id }, orderBy: { version: 'desc' }, select: { id: true },
    });
    if (!reviewed || review?.submissionId !== reviewed.id || !app.organizationId) {
      throw new StageActionError('review_not_ready', 'Reload and review the current Stage 2 submission.');
    }
    const correction = action === 'Correction Requested' ? stageTwoCorrectionSchema.parse(review) : null;
    await tx.hiringStage.update({ where: { id: stage2.id }, data: { status: action } });
    await tx.jobApplication.update({ where: { id: applicationId }, data: { status: action === 'Rejected' ? 'Rejected' : 'Candidate Information Required',
      recruitmentStatus: action === 'Rejected' && app.recruitmentStatus ? 'REJECTED' : undefined, version: { increment: 1 }, } });
    await tx.stageApproval.create({ data: {
      stageId: stage2.id, action, adminEmail, notes, reviewedSubmissionId: reviewed.id,
      candidateFacingNote: correction?.instructions,
    } });
    const notification = correction ? await enqueueHrEmail(tx, {
      organizationId: app.organizationId, recipient: app.applicant.email,
      template: 'stage-2-correction-requested', subject: stage2CorrectionSubject,
      payload: { applicationId, submissionId: reviewed.id },
      idempotencyKey: `stage-2-correction:${applicationId}:${reviewed.id}`,
    }) : null;
    if (action === 'Rejected') await recordReviewedStageRejection(tx, app, 2, adminEmail);
    await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: adminEmail, action: action === 'Rejected' ? 'Admin rejected Stage 2' : 'Admin requested Stage 2 correction', metadata: {
      reviewedSubmissionId: reviewed.id, ...(correction && { notification: notification?.id ?? 'suppressed' }),
    } } });
    return { alreadySameStatus, stage2Found: true, previousStage2Status: stage2.status, notificationQueued: Boolean(notification) };
  });
}

export async function approveStage3(applicationId: string, adminEmail: string, notes?: string, authorize?: (tx: Prisma.TransactionClient) => Promise<unknown>) {
  return prisma.$transaction(async (tx) => {
    await authorize?.(tx);
    const app = await tx.jobApplication.findUnique({ where: { id: applicationId } });
    if (!app || app.deletedAt) throw new StageActionError('missing_application', 'Application not found.');
    const [stage3, stage4] = await Promise.all([
      tx.hiringStage.findFirst({ where: { applicationId, stageOrder: 3 }, include: { stage3Draft: { select: { stageId: true } } } }),
      tx.hiringStage.findFirst({ where: { applicationId, stageOrder: 4 } }),
    ]);
    if (!stage3 || !stage4) throw new StageActionError('missing_stage', 'Required stage row is missing.');
    const alreadyApproved = stageDecisionIsRepeat(app, stage3, true);
    if (alreadyApproved) return { alreadyApproved, stage3Found: true, stage4Found: true, previousStage3Status: stage3.status };
    const screening = parseStage3Metadata(stage3.metadata);
    if (stage3.stage3Draft && !screening.releasedAt) {
      const waivers = app.organizationId && await requireCurrentScreeningResolution(tx, { applicationId, organizationId: app.organizationId });
      if (!waivers?.length) throw new StageActionError('review_not_ready', 'Release the saved Stage 3 draft before approval.');
    }
    if (stage3.status === 'Correction Requested' || ((screening.requiresCandidateResponse || screening.requiresUpload) &&
      (!['Under Review', 'Submitted'].includes(stage3.status) || !await hasStage3InstructionResponse(tx, stage3.id)))) {
      throw new StageActionError('review_not_ready', 'The required screening response is not ready for review.');
    }
    await syncApprovedRecruitmentStage(tx, app, 3, adminEmail);
    if (!alreadyApproved) await tx.hiringStage.update({ where: { id: stage3.id }, data: { status: 'Approved', approvedAt: new Date() } });
    if (stage4.status === 'Locked') await tx.hiringStage.update({ where: { id: stage4.id }, data: { status: 'Available', unlockedAt: stage4.unlockedAt ?? new Date() } });
    await tx.jobApplication.update({ where: { id: applicationId }, data: { status: 'Offer Pending', currentStageOrder: 4 } });
    const reviewed = await tx.stageSubmission.findFirst({ where: { stageId: stage3.id }, orderBy: { version: 'desc' }, select: { id: true } });
    if (!alreadyApproved) await tx.stageApproval.create({ data: { stageId: stage3.id, action: 'Approved', adminEmail, notes, reviewedSubmissionId: reviewed?.id } });
    await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: adminEmail, action: alreadyApproved ? 'Admin approval skipped; Stage 3 already approved' : 'Admin approved Stage 3', metadata: { alreadyApproved } } });
    return { alreadyApproved, stage3Found: true, stage4Found: true, previousStage3Status: stage3.status };
  }, { isolationLevel: 'Serializable' });
}

export async function recordAdminStage3Action(applicationId: string, action: 'Rejected' | 'Correction Requested', adminEmail: string, notes?: string, authorize?: (tx: Prisma.TransactionClient) => Promise<unknown>) {
  return prisma.$transaction(async (tx) => {
    await authorize?.(tx);
    const app = await tx.jobApplication.findUnique({ where: { id: applicationId } });
    if (!app || app.deletedAt) throw new StageActionError('missing_application', 'Application not found.');
    const stage3 = await tx.hiringStage.findFirst({ where: { applicationId, stageOrder: 3 } });
    if (!stage3) throw new StageActionError('missing_stage', 'Stage 3 row is missing.');
    const alreadySameStatus = stage3.status === action;
    if (alreadySameStatus) return { alreadySameStatus, stage3Found: true, previousStage3Status: stage3.status };
    stageDecisionIsRepeat(app, stage3, false);
    if (action === 'Correction Requested' && !parseStage3Metadata(stage3.metadata).releasedAt &&
        !await tx.stageSubmission.findFirst({ where: { stageId: stage3.id }, select: { id: true } })) {
      throw new StageActionError('review_not_ready', 'There are no published instructions or candidate submissions to correct.');
    }
    if (!alreadySameStatus) await tx.hiringStage.update({ where: { id: stage3.id }, data: { status: action } });
    await tx.jobApplication.update({ where: { id: applicationId }, data: { status: action === 'Rejected' ? 'Rejected' : 'Screening', currentStageOrder: 3,
      recruitmentStatus: action === 'Rejected' && app.recruitmentStatus ? 'REJECTED' : undefined, version: { increment: 1 }, } });
    if (!alreadySameStatus) await tx.stageApproval.create({ data: { stageId: stage3.id, action, adminEmail, notes } });
    if (action === 'Rejected') await recordReviewedStageRejection(tx, app, 3, adminEmail);
    await tx.auditLog.create({ data: { applicationId, actorType: 'admin', actorRef: adminEmail, action: action === 'Rejected' ? 'Admin rejected Stage 3' : 'Admin requested Stage 3 correction', metadata: { alreadySameStatus } } });
    return { alreadySameStatus, stage3Found: true, previousStage3Status: stage3.status };
  });
}

export async function acceptOffer(applicationId: string, note?: string, authorize?: (tx: Prisma.TransactionClient) => Promise<unknown>) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "JobApplication" WHERE id = ${applicationId} FOR UPDATE`;
    await authorize?.(tx);
    const app = await tx.jobApplication.findUnique({ where: { id: applicationId } });
    if (!app || app.deletedAt) throw new StageActionError('missing_application', 'Application not found.');
    const [stage4, stage5, offer] = await Promise.all([
      tx.hiringStage.findFirst({ where: { applicationId, stageOrder: 4 } }),
      tx.hiringStage.findFirst({ where: { applicationId, stageOrder: 5 } }),
      tx.offer.findUnique({ where: { applicationId } }),
    ]);
    if (!stage4 || !stage5) throw new StageActionError('missing_stage', 'Required stage row is missing.');
    if (app.currentStageOrder > 4 || ['Hired', 'Rejected', 'Withdrawn'].includes(app.status) || !['Available', 'In Progress', 'Correction Requested'].includes(stage4.status)) throw new StageActionError('action_failed', 'Offer stage is closed.');
    if (!offer || offer.status !== 'Released') throw new StageActionError('action_failed', 'Offer is not open.');
    if (offer.offerExpiryDate && offer.offerExpiryDate.getTime() < Date.now()) throw new StageActionError('action_failed', 'Offer expired.');
    await tx.offer.update({ where: { applicationId }, data: { status: 'Accepted', candidateDecisionAt: new Date(), candidateDecisionNote: note || null } });
    await tx.hiringStage.update({ where: { id: stage4.id }, data: { status: 'Approved', approvedAt: new Date() } });
    await tx.hiringStage.update({ where: { id: stage5.id }, data: { status: 'Available', unlockedAt: stage5.unlockedAt ?? new Date() } });
    await tx.jobApplication.update({ where: { id: applicationId }, data: { status: 'Agreement Pending', currentStageOrder: 5 } });
    await tx.auditLog.create({ data: { applicationId, actorType: 'applicant', actorRef: 'masked-email', action: 'Candidate accepted offer', metadata: { decisionAccepted: true, notePresent: Boolean(note) } } });
  });
}
