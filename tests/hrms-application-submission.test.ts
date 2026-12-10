import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const { enqueueHrEmail } = vi.hoisted(() => ({ enqueueHrEmail: vi.fn() }));
vi.mock('@/lib/hr/notifications/outbox', () => ({ enqueueHrEmail }));
vi.mock('@/lib/hr/audit', () => ({ appendHrAudit: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
import { submitApplication } from '@/lib/hr/recruitment/applications';
const organizationId = 'cm00000000000000000000001';
const vacancyId = 'cm00000000000000000000002';
const now = new Date('2026-09-06T12:00:00Z');
const input = { organizationId, vacancyId, idempotencyKey: 'submission-key-0001', firstName: 'Test', lastName: 'Candidate',
  email: 'candidate@example.invalid', privacyConsent: true as const, intakeSessionToken: '1'.repeat(64) };
const candidate = Object.freeze({ id: 'candidate', organizationId, email: input.email, firstName: input.firstName, lastName: input.lastName, fullName: 'Test Candidate' });

function fixture() {
  const vacancy = { id: vacancyId, status: 'OPEN', opensAt: null, applicationDeadline: null, filledOpenings: 0, numberOfOpenings: 2, title: 'Role', vacancyNumber: 'V1', hiringTeamId: 'team',
    organizationId, applicationLimit: null, careersVisible: true, publishedAt: new Date('2026-01-01'),
    intakeHrFallbackEnabled: false, responsibleHrUserId: 'hr',
  };
  return {
    $queryRaw: vi.fn().mockResolvedValue([{ id: vacancyId }]),
    jobApplication: { findUnique: vi.fn().mockResolvedValue(null), findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]), create: vi.fn().mockResolvedValue({ id: 'application', applicationId: 'APL1' }) },
    hrVacancy: { findFirstOrThrow: vi.fn().mockResolvedValue(vacancy) },
    hrFinalHiringOwner: { findUnique: vi.fn().mockResolvedValue({ userId: 'owner', revision: 1 }) },
    hrCandidateIntakePolicy: { findMany: vi.fn().mockResolvedValue([{
      id: 'policy', identityMode: 'SYNTHETIC_PRIOR_PROOF', activeApplicationMode: 'ONE_ACTIVE_PER_VACANCY',
      approvedByUserId: 'owner', ownerRevision: 1,
    }]) },
    hrCandidateIdentityClaim: { findFirst: vi.fn().mockResolvedValue({
      id: 'claim', identity: { id: 'verified-id', applicantId: candidate.id, organizationId,
        proofReference: 'SYNTHETIC_M2:test-applicant', policyId: 'policy', applicant: candidate },
    }) },
    hrHiringTeamMember: { findFirst: vi.fn().mockResolvedValue({ user: { id: 'reviewer', email: 'team@example.test' } }) },
    hrUser: { findFirst: vi.fn().mockResolvedValue({ id: 'owner' }) },
    applicant: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: 'candidate', fullName: 'Test Candidate' }) },
    hrRecruitmentGlobalNumberSequence: { upsert: vi.fn().mockResolvedValue({ lastValue: 1 }) },
    hiringStage: { createMany: vi.fn() }, hrApplicationStageHistory: { create: vi.fn() }, hrApplicationReviewTask: { create: vi.fn() },
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('MISSION2_DISPOSABLE', '1');
  vi.stubEnv('APP_ENV', 'test');
  vi.stubEnv('APP_BASE_URL', 'http://127.0.0.1:3186');
  vi.stubEnv('DATABASE_URL', 'postgresql://zentric_m2_app@127.0.0.1:55448/zentric_m2_acceptance');
});
afterEach(() => vi.unstubAllEnvs());
describe('alternate application submission preserves consolidated stage flow', () => {
  it('creates all eight stages and notifies only effective active hiring members', async () => {
    const tx = fixture();
    await submitApplication(tx as never, input, now);
    const rows = tx.hiringStage.createMany.mock.calls[0][0].data;
    expect(rows).toHaveLength(8);
    expect(rows.map((r: { stageOrder: number }) => r.stageOrder)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(rows[0].status).toBe('Under Review');
    expect(rows.slice(1).every((r: { status: string }) => r.status === 'Locked')).toBe(true);
    const notices = enqueueHrEmail.mock.calls.map((call) => call[1]);
    expect(notices.filter((n) => n.template === 'hr-new-application').map((n) => n.recipient)).toEqual(['team@example.test']);
    expect(notices.some((n) => n.recipient === 'hr@example.test')).toBe(false);
    expect(tx.hrHiringTeamMember.findFirst.mock.calls[0][0].where).toMatchObject({
      status: 'ACTIVE', effectiveFrom: { lte: now }, user: { organizationId, status: 'ACTIVE' },
      permissions: { some: { permission: 'application.review', revokedAt: null } },
    });
  });
  it('returns same-scope idempotent submission without duplicate stages or email', async () => {
    const tx = fixture(); const prior = { id: 'existing', organizationId, vacancyId, applicantId: 'candidate', candidateIdentityId: 'verified-id' };
    tx.jobApplication.findUnique.mockResolvedValue(prior);
    expect(await submitApplication(tx as never, input, now)).toBe(prior);
    expect(tx.hiringStage.createMany).not.toHaveBeenCalled();
    expect(enqueueHrEmail).not.toHaveBeenCalled();
  });
  it('cannot change or fall back to determining identity from a submitted email or name', async () => {
    const tx = fixture();
    await expect(submitApplication(tx as never, { ...input, firstName: 'Different' }, now)).rejects.toThrow('Applications cannot be accepted');
    await expect(submitApplication(tx as never, { ...input, intakeSessionToken: undefined }, now)).rejects.toThrow('Applications cannot be accepted');
    expect(tx.applicant.findFirst).not.toHaveBeenCalled();
    expect(tx.applicant.create).not.toHaveBeenCalled();
    expect(tx.jobApplication.create).not.toHaveBeenCalled();
  });
  it.each([{ organizationId: 'other', vacancyId }, { organizationId, vacancyId: 'other' }])('denies cross-scope idempotency reuse', async (scope) => {
    const tx = fixture(); tx.jobApplication.findUnique.mockResolvedValue({ id: 'existing', ...scope });
    await expect(submitApplication(tx as never, input, now)).rejects.toThrow('Applications cannot be accepted');
    expect(tx.jobApplication.create).not.toHaveBeenCalled();
    expect(enqueueHrEmail).not.toHaveBeenCalled();
  });
  it('holds a prior active or policy-dependent case without committing another application', async () => {
    const tx = fixture();
    tx.jobApplication.findMany.mockResolvedValue([{ id: 'previous', recruitmentStatus: 'PENDING_REVIEW' }]);
    await expect(submitApplication(tx as never, input, now)).rejects.toThrow('Applications cannot be accepted');
    expect(tx.jobApplication.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { organizationId, vacancyId, candidateIdentityId: 'verified-id' },
    }));
    expect(tx.jobApplication.create).not.toHaveBeenCalled();
    expect(enqueueHrEmail).not.toHaveBeenCalled();
  });
  it('holds first intake when applicant matching and occupancy policy is unconfigured', async () => {
    const tx = fixture();
    tx.hrCandidateIntakePolicy.findMany.mockResolvedValue([]);
    await expect(submitApplication(tx as never, input, now)).rejects.toThrow('Applications cannot be accepted');
    expect(tx.applicant.create).not.toHaveBeenCalled();
    expect(tx.jobApplication.create).not.toHaveBeenCalled();
  });
  it('holds a historical row linked to the registered applicant when that case has no authoritative identity linkage', async () => {
    const tx = fixture();
    tx.jobApplication.findFirst.mockResolvedValue({ id: 'historical-unlinked' });
    await expect(submitApplication(tx as never, input, now)).rejects.toThrow('Applications cannot be accepted');
    expect(tx.jobApplication.create).not.toHaveBeenCalled();
  });
});
