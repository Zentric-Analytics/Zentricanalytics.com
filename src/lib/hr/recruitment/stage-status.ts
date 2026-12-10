import crypto from 'node:crypto';
import type { JobApplication, Prisma } from '@prisma/client';
import { requireCurrentScreeningResolution } from './screening-progress';

const stageTargets = { 1: 'UNDER_REVIEW', 2: 'INTERVIEW_PENDING', 3: 'FINAL_REVIEW' } as const;

type HistoricalStage = { stageOrder: number; status: string; approvals: { action: string }[] };
type Repair = { stage: 1 | 2 | 3; reason?: never } | { stage: null; reason: string };

export function historicalStageRepair(
  app: Pick<JobApplication, 'deletedAt' | 'vacancyId' | 'currentStageOrder' | 'recruitmentStatus' | 'status'>,
  stages: HistoricalStage[], hasOffer: boolean,
): Repair {
  if (app.deletedAt || ['Rejected', 'Withdrawn', 'Hired'].includes(app.status) || !app.vacancyId || app.currentStageOrder > 4 ||
      !['PENDING_REVIEW', 'UNDER_REVIEW', 'INFORMATION_REQUESTED', 'SHORTLISTED'].includes(app.recruitmentStatus ?? '')) {
    return { stage: null, reason: 'This record is not eligible for early-stage synchronization.' };
  }
  if (hasOffer) return { stage: null, reason: 'Existing offers require a separate reviewed reconciliation.' };
  let stage: 0 | 1 | 2 | 3 = 0;
  for (const order of [1, 2, 3] as const) {
    const row = stages.find(item => item.stageOrder === order);
    if (!row || !['Approved', 'Completed'].includes(row.status) || !row.approvals.some(decision => decision.action === 'Approved')) break;
    stage = order;
  }
  if (!stage || app.currentStageOrder !== stage + 1) {
    return { stage: null, reason: 'The stage position and recorded approval evidence do not agree.' };
  }
  if (app.recruitmentStatus === stageTargets[stage] || (stage === 1 && app.recruitmentStatus === 'SHORTLISTED')) {
    return { stage: null, reason: 'This record is already synchronized with its stage approvals.' };
  }
  return { stage };
}

/** Synchronize the reviewed stage decision, never infer an interview or assessment result. */
export async function syncApprovedRecruitmentStage(
  tx: Prisma.TransactionClient, app: JobApplication, stage: 1 | 2 | 3, actorEmail: string, reconciliation = false,
) {
  if (!app.organizationId || !app.vacancyId || !app.recruitmentStatus) return;
  if (app.deletedAt || ['Rejected', 'Withdrawn', 'Hired'].includes(app.status) ||
      ['REJECTED', 'WITHDRAWN', 'ON_HOLD'].includes(app.recruitmentStatus)) {
    throw new Error('This application cannot advance while closed or on hold.');
  }
  const early = ['PENDING_REVIEW', 'UNDER_REVIEW', 'INFORMATION_REQUESTED', 'SHORTLISTED'];
  const target = stageTargets[stage];
  const waiverDecisionIds = stage === 3 ? await requireCurrentScreeningResolution(tx, { applicationId: app.id, organizationId: app.organizationId }) : [];
  const eligible = stage === 1 ? ['PENDING_REVIEW', 'INFORMATION_REQUESTED'] : stage === 2 ? early :
    [...early, 'INTERVIEW_PENDING', 'INTERVIEW_COMPLETED', 'ASSESSMENT_COMPLETED', 'SCREENING_WAIVED'];
  if (app.recruitmentStatus === target) return;
  if (!eligible.includes(app.recruitmentStatus)) {
    throw new Error('Recruitment progress conflicts with this stage decision. Review the application before continuing.');
  }
  const updated = await tx.jobApplication.updateMany({
    where: { id: app.id, organizationId: app.organizationId, deletedAt: null, version: app.version, recruitmentStatus: app.recruitmentStatus },
    data: { recruitmentStatus: target, version: { increment: 1 } },
  });
  if (updated.count !== 1) throw new Error('Application changed concurrently. Reload and try again.');
  await tx.hrApplicationStageHistory.create({ data: {
    organizationId: app.organizationId, applicationId: app.id,
    previousState: app.recruitmentStatus, newState: target, actorType: 'ADMIN',
    reason: reconciliation ? `Synchronized from recorded Stage ${stage} approval` : `Approved applicant Stage ${stage}`,
    source: reconciliation ? 'REVIEWED_STAGE_RECONCILIATION' : 'REVIEWED_STAGE', correlationId: crypto.randomUUID(),
    metadata: { stageOrder: stage, reviewerEmail: actorEmail, waiverDecisionIds },
  } });
}

export async function recordReviewedStageRejection(
  tx: Prisma.TransactionClient,
  app: Pick<JobApplication, 'id' | 'organizationId' | 'recruitmentStatus'>,
  stage: number,
  actorEmail: string,
) {
  if (!app.organizationId || !app.recruitmentStatus || app.recruitmentStatus === 'REJECTED') return;
  await tx.hrApplicationStageHistory.create({ data: {
    organizationId: app.organizationId, applicationId: app.id,
    previousState: app.recruitmentStatus, newState: 'REJECTED', actorType: 'ADMIN',
    reason: `Rejected applicant Stage ${stage}`, source: 'REVIEWED_STAGE', correlationId: crypto.randomUUID(),
    metadata: { stageOrder: stage, reviewerEmail: actorEmail },
  } });
}

/** Explicit, scoped repair for pre-offer records created before stage synchronization. */
export async function reconcileRecruitmentStageStatus(tx: Prisma.TransactionClient, input: {
  applicationId: string; organizationId: string; expectedVersion: number; actorEmail: string;
}) {
  const app = await tx.jobApplication.findFirstOrThrow({ where: {
    id: input.applicationId, organizationId: input.organizationId, deletedAt: null,
  } });
  if (app.version !== input.expectedVersion) throw new Error('Application changed concurrently. Reload and try again.');
  const [offer, legacyOffer, stages] = await Promise.all([
    tx.hrRecruitmentOffer.findUnique({ where: { applicationId: app.id } }),
    tx.offer.findUnique({ where: { applicationId: app.id } }),
    tx.hiringStage.findMany({ where: { applicationId: app.id, stageOrder: { lte: 3 } }, include: { approvals: true } }),
  ]);
  const repair = historicalStageRepair(app, stages, Boolean(offer || legacyOffer));
  if (repair.stage === null) throw new Error(repair.reason);
  await syncApprovedRecruitmentStage(tx, app, repair.stage, input.actorEmail, true);
}
