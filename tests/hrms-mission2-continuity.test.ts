import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { agreementContentDigest } from '../src/lib/hr/recruitment/agreement-revisions';
import { readStageOneCorrection } from '../src/lib/hr/recruitment/candidate-corrections';
import { requireReplacementSelection, unreplacedCancellations } from '../src/lib/hr/recruitment/screening-progress';
import { publicVacancyAvailability } from '../src/lib/hr/recruitment/vacancy-intake';

describe('Mission 2 exact recruitment evidence contracts', () => {
  it('keeps the agreement digest stable across JSONB key order and changes it when the accepted offer or text changes', () => {
    const base = { title: 'Agreement', agreementText: 'Reviewed role agreement', roleSchedule: { a: 'first', b: 'second' } };
    expect(agreementContentDigest('offer-1', base)).toBe(agreementContentDigest('offer-1', {
      ...base, roleSchedule: { b: 'second', a: 'first' },
    }));
    expect(agreementContentDigest('offer-1', base)).not.toBe(agreementContentDigest('offer-2', base));
    expect(agreementContentDigest('offer-1', base)).not.toBe(agreementContentDigest('offer-1', {
      ...base, agreementText: 'Different agreement content',
    }));
  });

  it('accepts only version-bound Stage 1 correction fields in the explicitly supported scope', () => {
    const request = { submissionId: 'stage-1-v1', instructions: 'Replace the résumé.', fields: ['cv', 'cv'] };
    expect(readStageOneCorrection({ stageOneCorrection: request })).toEqual({ ...request, fields: ['cv'] });
    expect(readStageOneCorrection({ stageOneCorrection: { ...request, fields: ['email'] } })).toBeNull();
    expect(readStageOneCorrection({ stageOneCorrection: { ...request, submissionId: '' } })).toBeNull();
  });

  it('retains only the unresolved end of a replacement chain and requires selecting it', () => {
    const records = [
      { id: 'original', status: 'CANCELLED', replacesId: null },
      { id: 'replacement', status: 'CANCELLED', replacesId: 'original' },
      { id: 'separate', status: 'COMPLETED', replacesId: null },
    ];
    const unresolved = unreplacedCancellations(records);
    expect(unresolved.map(record => record.id)).toEqual(['replacement']);
    expect(() => requireReplacementSelection(unresolved, 'original')).toThrow('current cancelled activity');
    expect(requireReplacementSelection(unresolved, 'replacement')).toBe('replacement');
    expect(unreplacedCancellations([...records, { id: 'successor', status: 'SCHEDULED', replacesId: 'replacement' }])).toEqual([]);
  });
});

describe('Mission 2 vacancy application eligibility', () => {
  beforeEach(() => {
    vi.stubEnv('MISSION2_DISPOSABLE', '1');
    vi.stubEnv('APP_ENV', 'test');
    vi.stubEnv('APP_BASE_URL', 'http://127.0.0.1:3186');
    vi.stubEnv('DATABASE_URL', 'postgresql://zentric_m2_app@127.0.0.1:55448/zentric_m2_acceptance');
  });
  afterEach(() => vi.unstubAllEnvs());
  const now = new Date('2026-12-07T12:00:00Z');
  const vacancy = { id: 'vacancy', organizationId: 'org', hiringTeamId: 'team', responsibleHrUserId: 'hr',
    responsibleHrTeamId: 'hr-team', publishedAt: new Date('2026-12-01'), careersVisible: true, status: 'OPEN' as const,
    opensAt: null, applicationDeadline: null, numberOfOpenings: 2, filledOpenings: 0, applicationLimit: null,
    intakeHrFallbackEnabled: false };
  const reviewer = { id: 'reviewer', email: 'reviewer@example.test' };
  function store() {
    return {
      jobApplication: { count: vi.fn().mockResolvedValue(1) },
      hrFinalHiringOwner: { findUnique: vi.fn().mockResolvedValue({ userId: 'owner', revision: 1 }) },
      hrCandidateIntakePolicy: { findMany: vi.fn().mockResolvedValue([{
        identityMode: 'SYNTHETIC_PRIOR_PROOF', activeApplicationMode: 'ONE_ACTIVE_PER_VACANCY',
        applicationLimitMode: 'COMMITTED_APPLICATIONS', approvedByUserId: 'owner', ownerRevision: 1,
      }]) },
      hrHiringTeamMember: { findFirst: vi.fn().mockResolvedValue({ user: reviewer }) },
      hrUser: { findFirst: vi.fn().mockImplementation(async ({ where }: { where: { id: string } }) =>
        where.id === 'hr' ? { id: 'hr', email: 'hr@example.test' } : { id: 'owner' }) },
    };
  }

  it('keeps a closed advertised vacancy unavailable and checks positions and application limits separately', async () => {
    const db = store();
    const client = db as unknown as PrismaClient;
    expect(await publicVacancyAvailability(client, { ...vacancy, status: 'CLOSED', careersVisible: false }, now)).toMatchObject({ available: false });
    expect(await publicVacancyAvailability(client, { ...vacancy, filledOpenings: 2 }, now)).toMatchObject({ label: 'Filled' });
    expect(db.jobApplication.count).not.toHaveBeenCalled();
    expect(await publicVacancyAvailability(client, { ...vacancy, applicationLimit: 1 }, now)).toMatchObject({ available: false });
    expect(db.jobApplication.count).toHaveBeenCalledWith({ where: { organizationId: 'org', vacancyId: 'vacancy' } });
  });

  it('routes to named HR only for the explicitly enabled vacancy fallback', async () => {
    const db = store();
    const client = db as unknown as PrismaClient;
    db.hrHiringTeamMember.findFirst.mockResolvedValue(null);
    db.hrUser.findFirst.mockImplementation(async ({ where }: { where: { id?: string; isPrimaryAdmin?: boolean } }) =>
      where.isPrimaryAdmin ? null : where.id === 'hr' ? { id: 'hr', email: 'hr@example.test' } : null);
    expect(await publicVacancyAvailability(client, vacancy, now)).toMatchObject({ available: false });
    expect(db.hrUser.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ isPrimaryAdmin: true }) }));
    expect(await publicVacancyAvailability(client, { ...vacancy, intakeHrFallbackEnabled: true }, now))
      .toMatchObject({ available: true, reviewer: { id: 'hr', route: 'HR' } });
  });

  it('allows intake with an authorized named reviewer and no hiring team', async () => {
    const db = store();
    const client = db as unknown as PrismaClient;
    await expect(publicVacancyAvailability(client, { ...vacancy, hiringTeamId: null }, now))
      .resolves.toMatchObject({ available: true, reviewer: { id: 'hr', route: 'HR' } });
    expect(db.hrHiringTeamMember.findFirst).not.toHaveBeenCalled();
    expect(db.hrUser.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ organizationId: 'org', id: 'hr' }),
    }));
  });
});
