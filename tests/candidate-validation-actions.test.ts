import { beforeEach, describe, expect, it, vi } from 'vitest';
import { submitStage2, submitStage3, submitStage5, submitStage6, submitStage7 } from '@/app/track/actions';

const mocks = vi.hoisted(() => ({ access: vi.fn(), transaction: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ prisma: { applicationAccessCode: { findFirst: mocks.access }, $transaction: mocks.transaction } }));
vi.mock('@/lib/candidate-session', () => ({ candidateSessionToken: async () => 'synthetic-session' }));

beforeEach(() => vi.clearAllMocks());
describe('candidate action validation before persistence', () => {
  it.each([
    [submitStage2, ['fullLegalName', 'gender', 'primaryIdDocument', 'identityProcessingConsent', 'signatureName']],
    [submitStage3, ['declarationAccuracy']],
    [submitStage5, ['agreementRead', 'electronicSignatureConsent', 'signatureName']],
    [submitStage6, ['confirmedStartDate', 'dateOfBirth', 'changeNotificationAgreement', 'signatureName']],
    [submitStage7, ['finalDeclaration', 'finalHrApprovalUnderstanding', 'signatureName']],
  ] as const)('%s returns all missing field messages without echoing values or writing to the database', async (submit, names) => {
    const data = new FormData();
    data.set('primaryIdNumber', 'SYNTHETIC-HIDDEN-VALUE');
    data.set('signatureName', '    ');
    const result = await submit(data);
    for (const name of names) expect(result.fieldErrors).toHaveProperty(name, expect.any(String));
    expect(JSON.stringify(result)).not.toContain('SYNTHETIC-HIDDEN-VALUE');
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('applies released response and upload conditions, then rejects mislabeled bytes before storage', async () => {
    mocks.access.mockResolvedValue({ application: {
      id: 'fixture', stages: [{ id: 'screening', stageOrder: 3, status: 'Available', metadata: {
        releasedAt: '2025-01-01', requiresCandidateResponse: true, requiresUpload: true,
      } }],
    } });
    const data = new FormData();
    data.set('declarationAccuracy', 'on');
    expect(await submitStage3(data)).toEqual({ fieldErrors: { availability: expect.any(String), assessmentFile: expect.any(String) } });
    data.set('availability', 'Wednesday');
    data.set('assessmentFile', new File(['invalid'], 'exercise.pdf', { type: 'application/pdf' }));
    expect(await submitStage3(data)).toEqual({ fieldErrors: { assessmentFile: expect.stringContaining('extension') } });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
