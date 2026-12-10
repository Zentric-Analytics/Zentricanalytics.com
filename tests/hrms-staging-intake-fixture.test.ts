import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  currentIntakePolicy, currentStagingIntakeFixture, permitsSyntheticIntake, STAGING_FIXTURE_PRIOR_PROOF,
} from '../src/lib/hr/recruitment/candidate-intake-policy';
import { readVerifiedCandidateIntake, redeemCandidateIntakeClaim } from '../src/lib/hr/recruitment/candidate-intake-identity';

const organizationId = 'c' + 'o'.repeat(24);
const vacancyId = 'c' + 'v'.repeat(24);
const otherId = 'c' + 'x'.repeat(24);
const now = new Date('2026-12-07T20:30:00Z');
const fixture = { organizationId, vacancyId, email: 'controlled-stage-inbox@example.com', expiresAt: '2026-12-08T20:30:00Z' };
const boundEnvironment = {
  NODE_ENV: 'production',
  APP_ENV: 'staging',
  RENDER: 'true',
  IS_PULL_REQUEST: 'false',
  RENDER_SERVICE_ID: 'srv-d8s6ovvavr4c73fctksg',
  RENDER_SERVICE_TYPE: 'web',
  RENDER_GIT_REPO_SLUG: 'Zentric-Analytics/Zentricanalytics.com',
  RENDER_GIT_BRANCH: 'dev',
  APPLICATION_BASE_URL: 'https://staging.zentricanalytics.com',
  EMAIL_PROVIDER: 'resend',
  RESEND_API_KEY: 'offline-unit-placeholder',
  STAGING_EMAIL_RECIPIENT_ALLOWLIST: JSON.stringify([fixture.email]),
  HR_STAGING_INTAKE_FIXTURE: JSON.stringify(fixture),
} satisfies NodeJS.ProcessEnv;

describe('hosted staging intake fixture binding', () => {
  it('accepts the explicit exact staging service, mailbox and finite expiration', () => {
    expect(currentStagingIntakeFixture(boundEnvironment, now)).toEqual({ ...fixture, expiresAt: new Date(fixture.expiresAt) });
    expect(permitsSyntheticIntake(boundEnvironment)).toBe(false);
  });

  it.each([
    ['APP_ENV', 'production'],
    ['APP_ENV', 'test'],
    ['RENDER_SERVICE_ID', 'srv-d8s89fbeo5us73e7ljk0'],
    ['RENDER_SERVICE_TYPE', 'cron'],
    ['RENDER_GIT_REPO_SLUG', 'Zentric-Analytics/another-repo'],
    ['RENDER_GIT_BRANCH', 'main'],
    ['IS_PULL_REQUEST', 'true'],
    ['APPLICATION_BASE_URL', 'http://staging.zentricanalytics.com'],
    ['EMAIL_PROVIDER', 'console'],
    ['RESEND_API_KEY', ''],
    ['STAGING_EMAIL_RECIPIENT_ALLOWLIST', '[]'],
    ['STAGING_EMAIL_RECIPIENT_ALLOWLIST', '["other@example.com"]'],
    ['HR_STAGING_INTAKE_FIXTURE', '{'],
    ['HR_STAGING_INTAKE_FIXTURE', JSON.stringify({ ...fixture, expiresAt: now.toISOString() })],
  ])('rejects an untrusted or mismatched %s', (key, value) => {
    expect(currentStagingIntakeFixture({ ...boundEnvironment, [key]: value }, now)).toBeNull();
  });

  it('rejects a non-deliverable disposable mailbox in hosted staging', () => {
    const email = 'loopback-fixture@example.invalid';
    expect(currentStagingIntakeFixture({
      ...boundEnvironment, HR_STAGING_INTAKE_FIXTURE: JSON.stringify({ ...fixture, email }),
      STAGING_EMAIL_RECIPIENT_ALLOWLIST: JSON.stringify([email]),
    }, now)).toBeNull();
  });
});

const policy = {
  id: 'selected-policy', approvedByUserId: 'owner', ownerRevision: 4,
  identityMode: STAGING_FIXTURE_PRIOR_PROOF, activeApplicationMode: 'ONE_ACTIVE_PER_VACANCY',
  approvedAt: new Date('2026-12-07T20:05:00Z'),
  effectiveFrom: new Date('2026-12-07T20:00:00Z'), effectiveTo: new Date(fixture.expiresAt),
  reapplicationMode: null, appealMode: null,
};
const identity = {
  id: 'fixture-identity', applicantId: 'fixture-applicant', organizationId, policyId: policy.id,
  proofedByUserId: 'owner', provedAt: now, proofReference: `STAGING_FIXTURE:${vacancyId}`,
  applicant: { email: fixture.email, organizationId },
};
const token = 'a'.repeat(64);

function store() {
  const db = {
    hrFinalHiringOwner: { findUnique: vi.fn().mockResolvedValue({ userId: 'owner', revision: 4 }) },
    hrCandidateIntakePolicy: { findMany: vi.fn().mockResolvedValue([policy]) },
    hrUser: { findFirst: vi.fn().mockResolvedValue({ id: 'owner' }) },
    hrCandidateIdentityClaim: {
      findFirst: vi.fn().mockResolvedValue({ id: 'fixture-claim', expiresAt: new Date(fixture.expiresAt), identity }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    $queryRaw: vi.fn().mockResolvedValue([]),
  };
  return { db, tx: db as unknown as Parameters<typeof redeemCandidateIntakeClaim>[0] };
}

describe('hosted fixture owner policy and one-use intake proof', () => {
  beforeEach(() => {
    for (const [key, value] of Object.entries(boundEnvironment)) vi.stubEnv(key, value);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('refuses wrong organization or vacancy scope before reading owner policy', async () => {
    const { db, tx } = store();
    await expect(currentIntakePolicy(tx, otherId, now, vacancyId)).resolves.toBeNull();
    await expect(readVerifiedCandidateIntake(tx, organizationId, token, now, otherId)).resolves.toBeNull();
    await expect(readVerifiedCandidateIntake(tx, organizationId, token, now)).resolves.toBeNull();
    expect(db.hrCandidateIntakePolicy.findMany).not.toHaveBeenCalled();
    expect(db.hrCandidateIdentityClaim.findFirst).not.toHaveBeenCalled();
  });

  it('requires matching bounded owner approval and no broader exception policy', async () => {
    const { db, tx } = store();
    await expect(currentIntakePolicy(tx, organizationId, now, vacancyId)).resolves.toEqual(policy);
    for (const disallowed of [
      { effectiveTo: null },
      { effectiveTo: new Date('2026-12-09T20:30:00Z') },
      { identityMode: 'SYNTHETIC_PRIOR_PROOF' },
      { ownerRevision: 3 },
      { appealMode: 'EARLY_REJECTED_STAGE1_ONLY' },
      { reapplicationMode: 'SAME_VACANCY_APPROVED' },
    ]) {
      db.hrCandidateIntakePolicy.findMany.mockResolvedValueOnce([{ ...policy, ...disallowed }]);
      await expect(currentIntakePolicy(tx, organizationId, now, vacancyId)).resolves.toBeNull();
    }
  });

  it('accepts only registered, owner-proved identity for this configured fixture', async () => {
    const { db, tx } = store();
    const claim = { id: 'fixture-claim', identity };
    await expect(readVerifiedCandidateIntake(tx, organizationId, token, now, vacancyId)).resolves.toMatchObject({ claimId: claim.id, identity });
    for (const disallowed of [
      { proofReference: 'SYNTHETIC_M2:historical' },
      { proofReference: `STAGING_FIXTURE:${otherId}` },
      { proofedByUserId: 'different-owner' },
      { provedAt: new Date('2026-12-07T19:59:00Z') },
      { provedAt: new Date('2026-12-07T20:01:00Z') },
      { provedAt: new Date('2026-12-07T20:31:00Z') },
      { applicant: { ...identity.applicant, email: 'other@example.com' } },
      { applicant: { ...identity.applicant, organizationId: otherId } },
    ]) {
      db.hrCandidateIdentityClaim.findFirst.mockResolvedValueOnce({ ...claim, identity: { ...identity, ...disallowed } });
      await expect(readVerifiedCandidateIntake(tx, organizationId, token, now, vacancyId)).resolves.toBeNull();
    }
  });

  it('retains atomic one-use claim redemption and rejects a concurrent consumed claim', async () => {
    const { db, tx } = store();
    await expect(redeemCandidateIntakeClaim(tx, token, organizationId, now, vacancyId)).resolves.toMatch(/^[0-9a-f]{64}$/);
    expect(db.hrCandidateIdentityClaim.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'fixture-claim', consumedAt: null, revokedAt: null, expiresAt: { gt: now } },
    }));
    db.hrCandidateIdentityClaim.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(redeemCandidateIntakeClaim(tx, token, organizationId, now, vacancyId)).rejects.toThrow('Applications cannot be accepted');
  });
});
