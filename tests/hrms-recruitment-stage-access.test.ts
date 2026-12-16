import { describe, it, expect, vi } from 'vitest';
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/hr/permissions/authorize', () => ({ requireAuthenticatedUser: vi.fn() }));
vi.mock('@/lib/hr/recruitment/delegation', () => ({ assertVacancyCreatorOrDelegate: vi.fn() }));
import { assertRecruitmentStageAccess } from '@/lib/hr/recruitment/stage-access';
import { assertVacancyCreatorOrDelegate } from '@/lib/hr/recruitment/delegation';
import { StageAuthorityError } from '@/lib/hr/recruitment/stage-authority-error';

function fixture(member = false, hr = 'hr') {
  return {
    $queryRaw: vi.fn().mockResolvedValue([{ id: 'vacancy' }]),
    jobApplication: { findFirstOrThrow: vi.fn().mockResolvedValue({ id: 'app', vacancyId: 'vacancy' }) },
    hrUser: { findFirstOrThrow: vi.fn().mockResolvedValue({ id: 'actor' }), findFirst: vi.fn().mockResolvedValue({ id: 'actor' }) },
    hrUserRole: { findFirst: vi.fn().mockResolvedValue({ role: { key: 'HR_ADMIN' } }) },
    hrVacancy: { findFirstOrThrow: vi.fn().mockResolvedValue({ id: 'vacancy', hiringTeamId: 'team', responsibleHrUserId: hr }) },
    hrHiringTeamMember: { findFirst: vi.fn().mockResolvedValue(member ? { userId: 'actor' } : null) },
  };
}
const input = { applicationId: 'app', organizationId: 'org', actorUserId: 'actor', stage: 1 };
describe('preserved recruitment stage authority', () => {
  it.each([6, 7])('locks HR account and role eligibility before reading stage %s authority', async stage => {
    const tx = fixture(false, 'actor');
    await assertRecruitmentStageAccess(tx as never, { ...input, stage });
    const sql = tx.$queryRaw.mock.calls.map(([parts]) => Array.from(parts as TemplateStringsArray).join('?'));
    expect(sql.some(query => query.includes('"HrUserRole"') && query.includes('FOR SHARE'))).toBe(true);
    expect(sql.some(query => query.includes('"HrUser"') && query.includes('FOR SHARE'))).toBe(true);
    expect(tx.$queryRaw.mock.invocationCallOrder.at(-1)).toBeLessThan(tx.hrUser.findFirstOrThrow.mock.invocationCallOrder[0]);
  });
  it.each([1, 2, 3, 5])('holds membership eligibility locks before checking stage %s authority', async stage => {
    const tx = fixture(true);
    await assertRecruitmentStageAccess(tx as never, { ...input, stage });
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.hrHiringTeamMember.findFirst.mock.invocationCallOrder[0]);
  });
  it.each([1, 2, 3])('uses the safe authority explanation after membership removal at stage %s', async stage => {
    const tx = fixture(true);
    await assertRecruitmentStageAccess(tx as never, { ...input, stage });
    tx.hrHiringTeamMember.findFirst.mockResolvedValue(null);
    await expect(assertRecruitmentStageAccess(tx as never, { ...input, stage })).rejects.toBeInstanceOf(StageAuthorityError);
  });
  it('requires a scoped nondeleted application', async () => {
    const tx = fixture(true);
    await assertRecruitmentStageAccess(tx as never, input);
    expect(tx.jobApplication.findFirstOrThrow).toHaveBeenCalledWith({ where: { id: 'app', organizationId: 'org', deletedAt: null } });
  });
  it('fails closed for an unmapped legacy application', async () => {
    const tx = fixture(true); tx.jobApplication.findFirstOrThrow.mockResolvedValue({ id: 'app', vacancyId: null });
    await expect(assertRecruitmentStageAccess(tx as never, input)).rejects.toThrow('reviewed vacancy link');
  });
  it.each([1, 2, 3])('does not give blanket admin authority at stage %s', async (stage) => {
    await expect(assertRecruitmentStageAccess(fixture() as never, { ...input, stage })).rejects.toThrow(
      stage === 1 ? 'eligible hiring-team reviewer' : 'hiring-team member',
    );
  });
  it.each([6, 7])('requires the named HR person at stage %s', async (stage) => {
    await expect(assertRecruitmentStageAccess(fixture(true) as never, { ...input, stage })).rejects.toThrow('assigned HR');
    await expect(assertRecruitmentStageAccess(fixture(false, 'actor') as never, { ...input, stage })).resolves.toBeTruthy();
  });
  it.each([1, 2, 3, 4, 5, 6, 7])('allows the verified primary administrator to act independently at stage %s', async stage => {
    const tx = fixture(false, 'other-hr');
    tx.$queryRaw.mockImplementationOnce(async () => [{ authorized: true }]);
    await expect(assertRecruitmentStageAccess(tx as never, { ...input, stage })).resolves.toMatchObject({ id: 'app' });
    expect(tx.hrUser.findFirstOrThrow).toHaveBeenCalledWith({ where: {
      id: 'actor', organizationId: 'org', status: 'ACTIVE', deletedAt: null,
    } });
    expect(tx.hrVacancy.findFirstOrThrow).not.toHaveBeenCalled();
    expect(tx.hrHiringTeamMember.findFirst).not.toHaveBeenCalled();
  });
  it('does not allow the primary administrator designation to cross organization or active-application scope', async () => {
    const inactive = fixture();
    inactive.jobApplication.findFirstOrThrow.mockRejectedValue(new Error('scoped application missing'));
    await expect(assertRecruitmentStageAccess(inactive as never, input)).rejects.toThrow('scoped application missing');
    const withdrawn = fixture();
    withdrawn.jobApplication.findFirstOrThrow.mockResolvedValue({ id: 'app', vacancyId: 'vacancy', status: 'Withdrawn' });
    await expect(assertRecruitmentStageAccess(withdrawn as never, input)).rejects.toThrow('withdrawn');
  });
  it('authorizes the MFA-enrolled primary administrator independently of the named reviewer at Stage 8', async () => {
    const tx = fixture(false, 'separate-reviewer');
    tx.$queryRaw.mockResolvedValue([{ authorized: true }]);
    await expect(assertRecruitmentStageAccess(tx as never, { ...input, stage: 8 })).resolves.toBeTruthy();
    expect(tx.hrVacancy.findFirstOrThrow).not.toHaveBeenCalled();
    expect(tx.hrUser.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'actor', organizationId: 'org', mfaEnabled: true }),
    }));
    tx.$queryRaw.mockResolvedValue([]);
    await expect(assertRecruitmentStageAccess(tx as never, { ...input, stage: 8 })).rejects.toThrow('primary administrator with MFA');
  });
  it('uses creator/delegate approval for offers', async () => {
    await assertRecruitmentStageAccess(fixture() as never, { ...input, stage: 4 });
    expect(assertVacancyCreatorOrDelegate).toHaveBeenCalled();
  });
  it('allows either team member or creator/delegate for agreement', async () => {
    await expect(assertRecruitmentStageAccess(fixture(true) as never, { ...input, stage: 5 })).resolves.toBeTruthy();
    await expect(assertRecruitmentStageAccess(fixture() as never, { ...input, stage: 5 })).resolves.toBeTruthy();
  });
  it('rejects unknown stages', async () => {
    await expect(assertRecruitmentStageAccess(fixture(true) as never, { ...input, stage: 9 })).rejects.toThrow('Invalid');
  });
  it.each([6, 7])('denies revoked HR role even when still assigned at stage %s', async (stage) => {
    const tx = fixture(false, 'actor'); tx.hrUserRole.findFirst.mockResolvedValue(null);
    await expect(assertRecruitmentStageAccess(tx as never, { ...input, stage })).rejects.toThrow('retain an active');
  });
  it.each([6, 7])('requires an active scoped user before named HR approval at stage %s', async stage => {
    const tx = fixture(false, 'actor');
    const inactive = new Error('No active scoped user');
    tx.hrUser.findFirstOrThrow.mockRejectedValue(inactive);
    await expect(assertRecruitmentStageAccess(tx as never, { ...input, stage })).rejects.toBe(inactive);
    expect(tx.hrUser.findFirstOrThrow).toHaveBeenCalledWith({ where: { id: 'actor', organizationId: 'org', status: 'ACTIVE' } });
    expect(tx.hrUserRole.findFirst).not.toHaveBeenCalled();
  });
  it.each([6, 7])('rechecks the current named HR after reassignment at stage %s', async stage => {
    const tx = fixture(true, 'actor');
    await expect(assertRecruitmentStageAccess(tx as never, { ...input, stage })).resolves.toBeTruthy();
    tx.hrVacancy.findFirstOrThrow.mockResolvedValue({ id: 'vacancy', hiringTeamId: 'team', responsibleHrUserId: 'replacement' });
    await expect(assertRecruitmentStageAccess(tx as never, { ...input, stage })).rejects.toThrow('assigned HR');
    await expect(assertRecruitmentStageAccess(tx as never, { ...input, stage, actorUserId: 'replacement' })).resolves.toBeTruthy();
    expect(tx.hrUserRole.findFirst).toHaveBeenLastCalledWith({ where: {
      userId: 'replacement', revokedAt: null, role: { organizationId: 'org', key: { in: ['ADMIN', 'HR_ADMIN'] } },
    } });
  });
});
