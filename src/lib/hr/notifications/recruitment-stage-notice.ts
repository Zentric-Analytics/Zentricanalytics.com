import type { HrEmailOutbox, Prisma } from '@prisma/client';
import { normalizedEmail } from '../../environment-policy-rules.mjs';
import { isCurrentRecruitmentStage } from '../recruitment/stage-review';

/** Recheck the original case and recipient when a queued notice becomes due.
 * An unrelated application edit does not invalidate a current stage decision. */
export async function isCurrentStageNotice(tx: Prisma.TransactionClient, row: HrEmailOutbox) {
  const correction = row.template === 'stage-2-correction-requested';
  const combined = row.template === 'stage-2-approved-stage-3-available';
  if (!correction && !combined && row.template !== 'stage-3-instructions-available') return true;
  const payload = row.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      typeof payload.applicationId !== 'string' || !payload.applicationId) return false;
  const order = correction ? 2 : 3;
  const app = await tx.jobApplication.findFirst({
    where: { id: payload.applicationId, organizationId: row.organizationId, deletedAt: null, currentStageOrder: order,
      ...(combined && { stages: { some: { stageOrder: 2, status: 'Approved' } } }) },
    select: {
      status: true, currentStageOrder: true, recruitmentStatus: true, applicant: { select: { email: true } },
      stages: { where: { stageOrder: order }, select: {
        status: true, metadata: !correction,
        submissions: correction && { orderBy: { version: 'desc' }, take: 1, select: { id: true } },
        approvals: correction && { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1,
          select: { action: true, reviewedSubmissionId: true } },
      } },
    },
  });
  const recipient = normalizedEmail(row.recipient);
  if (!app || !recipient || !isCurrentRecruitmentStage(app, order) || app.stages.length !== 1 ||
      normalizedEmail(app.applicant.email) !== recipient) return false;
  const stage = app.stages[0];
  if (correction) {
    const decision = stage.approvals[0];
    return stage.status === 'Correction Requested' && decision?.action === stage.status &&
      typeof payload.submissionId === 'string' && decision.reviewedSubmissionId === payload.submissionId &&
      stage.submissions[0]?.id === payload.submissionId;
  }
  const metadata = stage.metadata;
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata) || !metadata.releasedAt ||
      !['In Progress', 'Submitted', 'Under Review', 'Correction Requested'].includes(stage.status) ||
      typeof payload.initial !== 'boolean' || (combined && !payload.initial)) return false;
  // The initial release remains identifiable if a later revision replaces it.
  // Updates refer to a specific active instruction revision.
  return typeof payload.revision === 'string' &&
    payload.revision === (payload.initial ? metadata.releasedAt : metadata.updatedAt);
}

const noticeNames: Record<string, string> = {
  'stage-2-correction-requested': 'Stage 2 correction',
  'stage-2-approved-stage-3-available': 'Stage 2 approval and Stage 3 release',
  'stage-3-instructions-available': 'Stage 3 instructions',
};

function noticeOutcome(row: Pick<HrEmailOutbox, 'status' | 'holdReason'>) {
  switch (row.status) {
    case 'PENDING': return 'Queued';
    case 'PROCESSING': return 'Processing';
    case 'PROVIDER_ACCEPTED': return 'Accepted by email provider; recipient delivery not confirmed';
    case 'DELIVERY_UNCONFIRMED': return 'Provider accepted; recipient delivery evidence not received';
    case 'DELAYED': return 'Recipient server reported a delay';
    case 'BOUNCED': return 'Bounced by recipient server';
    case 'PROVIDER_FAILED': return 'Email provider reports failure';
    case 'DELIVERED': return 'Delivered to recipient server; inbox placement and readership are not confirmed';
    case 'FAILED': return 'Failed · retry scheduled';
    case 'ABANDONED': return 'Failed · retries stopped';
    case 'HELD': return row.holdReason === 'PROVIDER_OUTCOME_UNCERTAIN'
      ? 'Delivery uncertain · held for reconciliation' : 'Held for review';
  }
}

/** Called after recruitment read authorization. Keep queue payloads, provider
 * identifiers, recipients and internal diagnostics out of the review page. */
export async function loadStageNoticeHistory(tx: Prisma.TransactionClient, scope: { organizationId: string; applicationId: string }) {
  const rows = await tx.hrEmailOutbox.findMany({
    where: { organizationId: scope.organizationId, template: { in: Object.keys(noticeNames) },
      payload: { path: ['applicationId'], equals: scope.applicationId } },
    select: { id: true, template: true, createdAt: true, status: true, holdReason: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  return rows.map(row => ({
    id: row.id, title: noticeNames[row.template], createdAt: row.createdAt, outcome: noticeOutcome(row),
  }));
}
