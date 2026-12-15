import type { Prisma } from '@prisma/client';
import { stage3ReleaseSubjects } from '@/lib/email-templates';
import { parseStage3Metadata } from '@/lib/hiring';
import { enqueueHrEmail } from '../notifications/outbox';

type Scope = { applicationId: string; organizationId: string };

/** Called under the same application lock as release. Existing independent
 * screening activities and their follow-ups retain their original visibility. */
export async function shouldAwaitStage3Release(tx: Prisma.TransactionClient, scope: Scope, hasPublishedActivity: boolean) {
  if (hasPublishedActivity) return false;
  const stage = await tx.hiringStage.findFirst({
    where: { applicationId: scope.applicationId, stageOrder: 3, application: { organizationId: scope.organizationId, currentStageOrder: 3 } },
    select: { metadata: true },
  });
  return Boolean(stage && !parseStage3Metadata(stage.metadata).releasedAt);
}

/** Publication, activity visibility and a single durable email intent commit
 * together. The worker handles delivery and reconciliation independently. */
export async function enqueueStage3Release(tx: Prisma.TransactionClient, { applicationId, organizationId }: Scope,
  release: { initial: boolean; revision: string }) {
  const app = await tx.jobApplication.findFirstOrThrow({
    where: { id: applicationId, organizationId, deletedAt: null, currentStageOrder: 3 },
    select: {
      applicant: { select: { email: true } },
      stages: { where: { stageOrder: 2, status: 'Approved' }, select: { id: true }, take: 1 },
      // A legacy direct send could still have an uncertain outcome. Preserve
      // every such record and never repeat its approval announcement.
      emails: { where: { template: 'stage-3-unlocked' }, select: { id: true }, take: 1 },
    },
  });
  if (release.initial) {
    // Activities cancelled privately must stay private after publication.
    const where = { applicationId, organizationId, awaitingStage3Release: true, status: { not: 'CANCELLED' } };
    const data = { awaitingStage3Release: false };
    await tx.hrInterview.updateMany({ where, data });
    await tx.hrAssessment.updateMany({ where, data });
  }
  const combined = release.initial && app.stages.length > 0 && app.emails.length === 0;
  const template = combined ? 'stage-2-approved-stage-3-available' : 'stage-3-instructions-available';
  const queued = await enqueueHrEmail(tx, {
    organizationId, recipient: app.applicant.email, template, subject: stage3ReleaseSubjects[template],
    payload: { applicationId, revision: release.revision, initial: release.initial },
    idempotencyKey: release.initial ? `stage-3-released:${applicationId}` : `stage-3-updated:${applicationId}:${release.revision}`,
  });
  return Boolean(queued);
}
