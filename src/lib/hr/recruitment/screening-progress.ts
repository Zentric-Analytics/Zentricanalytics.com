import type { Prisma } from '@prisma/client';
import { readScreeningWaivers } from './screening-waivers';

type Scope = { applicationId: string; organizationId: string };
type Activity = { id: string; status: string; replacesId: string | null };

export function unreplacedCancellations<T extends Activity>(records: T[]) {
  const replaced = new Set(records.map(record => record.replacesId));
  return records.filter(record => record.status === 'CANCELLED' && !replaced.has(record.id));
}

export async function lockScreeningApplication(tx: Prisma.TransactionClient, scope: Scope) {
  await tx.$queryRaw`SELECT id FROM "JobApplication" WHERE id = ${scope.applicationId}
    AND "organizationId" = ${scope.organizationId} FOR UPDATE`;
  const current = await tx.jobApplication.findFirstOrThrow({ where: { id: scope.applicationId, organizationId: scope.organizationId, deletedAt: null } });
  if (current.currentStageOrder > 3 || current.status === 'Withdrawn' || current.recruitmentStatus === 'WITHDRAWN' ||
      current.status === 'Rejected' || current.recruitmentStatus === 'REJECTED' || current.recruitmentStatus === 'ON_HOLD') {
    throw new Error('Screening is closed for this application.');
  }
  return current;
}

export async function screeningProgress(tx: Prisma.TransactionClient, scope: Scope) {
  const where = { organizationId: scope.organizationId, applicationId: scope.applicationId };
  const [interviews, assessments] = await Promise.all([
    tx.hrInterview.findMany({ where, select: { id: true, version: true, status: true, replacesInterviewId: true, awaitingStage3Release: true } }),
    tx.hrAssessment.findMany({ where, select: { id: true, version: true, status: true, replacesAssessmentId: true, awaitingStage3Release: true } }),
  ]);
  const cancelledInterviews = unreplacedCancellations(interviews.map(row => ({ ...row, replacesId: row.replacesInterviewId })));
  const cancelledAssessments = unreplacedCancellations(assessments.map(row => ({ ...row, replacesId: row.replacesAssessmentId })));
  const waivers = await readScreeningWaivers(tx, where, [
    ...cancelledInterviews.map(activity => ({ kind: 'INTERVIEW' as const, activity })),
    ...cancelledAssessments.map(activity => ({ kind: 'ASSESSMENT' as const, activity })),
  ]);
  const validWaivers = new Set(waivers.filter(row => row.status === 'WAIVED').map(row => `${row.activityKind}:${row.activityId}`));
  const interviewReplacements = cancelledInterviews.filter(row => !validWaivers.has(`INTERVIEW:${row.id}`));
  const assessmentReplacements = cancelledAssessments.filter(row => !validWaivers.has(`ASSESSMENT:${row.id}`));
  const interviewPending = interviews.some(row => row.status === 'SCHEDULED');
  const assessmentPending = assessments.some(row => ['PENDING', 'IN_PROGRESS'].includes(row.status));
  return {
    interviewReplacements, assessmentReplacements, interviewPending, assessmentPending, waivers,
    hasPublishedActivity: [...interviews, ...assessments].some(row => !row.awaitingStage3Release),
    interviewCompleted: interviews.some(row => row.status === 'COMPLETED'),
    assessmentCompleted: assessments.some(row => row.status === 'COMPLETED'),
  };
}

export class ScreeningOutstandingError extends Error {}

export async function requireCurrentScreeningResolution(tx: Prisma.TransactionClient, scope: Scope) {
  const progress = await screeningProgress(tx, scope);
  if (progress.interviewPending || progress.assessmentPending ||
      progress.interviewReplacements.length || progress.assessmentReplacements.length) {
    throw new ScreeningOutstandingError('Complete, replace, or obtain a current approved waiver for each outstanding screening activity.');
  }
  return progress.waivers.filter(waiver => waiver.status === 'WAIVED').map(waiver => waiver.decisionId!).sort();
}

export function requireReplacementSelection(cancellations: Activity[], requestedId?: string) {
  if (!requestedId && cancellations.length === 0) return undefined;
  if (!requestedId || !cancellations.some(row => row.id === requestedId)) {
    throw new Error('Select a current cancelled activity to replace.');
  }
  return requestedId;
}

export async function reconcileScreeningProgress(tx: Prisma.TransactionClient, scope: Scope) {
  const progress = await screeningProgress(tx, scope);
  const status = progress.interviewPending ? 'INTERVIEW_SCHEDULED'
    : progress.interviewReplacements.length ? 'INTERVIEW_PENDING'
    : progress.assessmentPending ? 'ASSESSMENT_PENDING'
    : progress.assessmentReplacements.length ? 'ASSESSMENT_REPLACEMENT_REQUIRED'
    : progress.assessmentCompleted ? 'ASSESSMENT_COMPLETED'
    : progress.interviewCompleted ? 'INTERVIEW_COMPLETED'
    : progress.waivers.some(waiver => waiver.status === 'WAIVED') ? 'SCREENING_WAIVED' : null;
  if (!status) return;
  await tx.jobApplication.updateMany({
    where: { id: scope.applicationId, organizationId: scope.organizationId, deletedAt: null, recruitmentStatus: { not: status } },
    data: { recruitmentStatus: status, version: { increment: 1 } },
  });
}
