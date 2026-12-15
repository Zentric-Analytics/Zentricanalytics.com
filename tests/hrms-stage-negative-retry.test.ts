import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ prisma: {} as Record<string, unknown>, send: vi.fn(), queue: vi.fn(), signed: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: () => { throw new Error('NEXT_REDIRECT'); } }));
vi.mock('@/lib/hr/permissions/authorize', () => ({ requireAuthenticatedUser: async () => ({ user: { id: 'hr', email: 'hr@example.test', organizationId: 'org' } }) }));
vi.mock('@/lib/hr/recruitment/stage-access', () => ({ assertRecruitmentStageAccess: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ prisma: mocks.prisma }));
vi.mock('@/lib/email', () => ({ sendAndRecordEmail: mocks.send }));
vi.mock('@/lib/hr/notifications/outbox', () => ({ enqueueHrEmail: mocks.queue }));
vi.mock('@/lib/hr/recruitment/agreement-revisions', () => ({
  requireAgreementOffer: vi.fn().mockResolvedValue({ id: 'approved-offer' }), requireSignedAgreementRevision: mocks.signed,
}));
vi.mock('@/lib/hr/recruitment/final-hiring', async (original) => ({
  ...await original<typeof import('@/lib/hr/recruitment/final-hiring')>(),
  requirePrimaryFinalHiringAuthority: vi.fn().mockResolvedValue(undefined),
}));
import { adminStage1Action, adminStage2Action, adminStage3Action, adminStage5Action, adminStage6Action, adminStage7Action, adminStage8Action } from '@/app/admin/applications/actions';

describe('negative decision retries preserve the first result', () => {
  it.each([1, 2, 3, 5, 6, 7, 8])('does not repeat correction/rejection writes at Stage %i', async order => {
    for (const decision of ['correction', 'reject']) {
      mocks.send.mockReset().mockResolvedValue({ status: 'sent' });
      mocks.queue.mockClear();
      const submission = { id: 'submission-1', signature: { confirmed: true } };
      const stage = { id: 'stage', stageOrder: order, status: order === 8 ? 'Available' : 'Under Review', submissions: order === 8 ? [] : [submission] };
      const app = { id: 'app', applicationId: 'TEST', organizationId: 'org', vacancyId: 'vacancy', deletedAt: null,
        currentStageOrder: order, status: order === 8 ? 'Final Review' : 'Under Review', applicant: { fullName: 'Synthetic Candidate', email: 'candidate@example.invalid' }, stages: [stage] };
      const agreement = { id: 'agreement', status: 'Submitted' };
      mocks.signed.mockResolvedValue({ agreement, stage, revision: { id: 'agreement-revision' }, submission });
      let decisions = 0;
      const approval = vi.fn().mockImplementation(async () => ({ id: `decision-${++decisions}` }));
      const tx = {
        $queryRaw: vi.fn().mockResolvedValue([{ id: 'app', authorized: true }]),
        hrUser: { findFirst: vi.fn().mockResolvedValue({ id: 'hr' }) },
        jobApplication: { findUnique: async () => app, findUniqueOrThrow: async () => app, findFirstOrThrow: async () => app,
          update: vi.fn().mockImplementation(async ({ data }) => Object.assign(app, data)) },
        hiringStage: { findFirst: async () => stage, findFirstOrThrow: async () => stage, update: vi.fn().mockImplementation(async ({ data }) => Object.assign(stage, data)) },
        stageSubmission: { findFirst: vi.fn().mockResolvedValue(submission) },
        hrApplicationReviewTask: { updateMany: vi.fn() }, hrPreHireConversion: { findFirst: vi.fn().mockResolvedValue(null) },
        employmentAgreement: { update: vi.fn() },
        hrApplicationStageHistory: { create: vi.fn().mockResolvedValue({ id: 'history' }) }, hrAuditEvent: { create: vi.fn().mockResolvedValue({ id: 'hr-audit' }) },
        stageApproval: { create: approval }, auditLog: { create: vi.fn().mockResolvedValue({}) },
      };
      Object.assign(mocks.prisma, { $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx), jobApplication: { findUnique: async () => app } });
      const action = ({ 1: adminStage1Action, 2: adminStage2Action, 3: adminStage3Action, 5: adminStage5Action, 6: adminStage6Action, 7: adminStage7Action, 8: adminStage8Action })[order]!;
      const fillDecision = () => {
        const form = new FormData();
        form.set('applicationDbId', 'app'); form.set('action', decision); form.set('notes', 'Synthetic review decision');
        form.set('candidateInstructions', 'Please correct the requested information.');
        form.set('candidateFacingNote', 'Please review the current instructions.');
        form.set('expectedSubmissionId', order === 8 ? '' : submission.id);
        form.append('correctionFields', 'skills');
        return form;
      };
      const notify = [1, 5, 8].includes(order) || (order === 2 && decision === 'correction') ? mocks.queue : mocks.send;
      const otherChannel = notify === mocks.queue ? mocks.send : mocks.queue;
      for (let i = 0; i < 2; i++) await expect(action(fillDecision())).rejects.toThrow('NEXT_REDIRECT');
      expect(approval).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenCalledTimes(1);
      expect(otherChannel).not.toHaveBeenCalled();
      expect(tx.auditLog.create).toHaveBeenCalledTimes(1);
      if (decision === 'correction') {
        // A new reply or reviewable evidence opens another actual decision.
        stage.status = order === 8 ? 'Available' : 'Under Review';
        submission.id = 'submission-2';
        await expect(action(fillDecision())).rejects.toThrow('NEXT_REDIRECT');
        expect(approval).toHaveBeenCalledTimes(2);
        expect(notify).toHaveBeenCalledTimes(2);
      }
    }
  });
});
