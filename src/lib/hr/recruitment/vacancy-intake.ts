import type { HrRoleKey, HrVacancy, Prisma } from '@prisma/client';
import { lockHrAccountEligibility, lockHrAuthority } from './hr-authority-lock';
import { lockHiringTeamAuthority } from './team-authority-lock';
import { isVacancyAcceptingApplications } from './states';
import { CandidateIntakeUnavailable } from './candidate-intake-policy';
import { hasCurrentPrimaryAdminAuthority, primaryAdminMfaSatisfied } from '../permissions/primary-admin';
export { CandidateIntakeUnavailable as VacancyIntakeUnavailableError };

const stageOneHrRoles: HrRoleKey[] = ['ADMIN', 'HR_ADMIN'];
const reviewPermission = 'application.review';
export const publicVacancyFilter = { publishedAt: { not: null }, OR: [
  { status: 'OPEN' as const, careersVisible: true }, { status: { in: ['CLOSED' as const, 'FILLED' as const] } },
] };
export const publicVacancyLinkFilter = { publishedAt: { not: null }, OR: [
  ...publicVacancyFilter.OR, { status: { in: ['PAUSED' as const, 'CANCELLED' as const] } },
] };

type IntakeStore = Pick<Prisma.TransactionClient, 'hrVacancy' | 'jobApplication' | 'hrHiringTeamMember' | 'hrUser' |
  'hrCandidateIntakePolicy' | 'hrFinalHiringOwner'>;
type IntakeVacancy = Pick<HrVacancy, 'id' | 'organizationId' | 'hiringTeamId' | 'responsibleHrUserId' |
  'responsibleHrTeamId' | 'publishedAt' | 'careersVisible' | 'status' | 'opensAt' | 'applicationDeadline' |
  'numberOfOpenings' | 'filledOpenings' | 'applicationLimit' | 'intakeHrFallbackEnabled'>;

export function intakeTeamMembership(vacancy: IntakeVacancy, now: Date): Prisma.HrHiringTeamMemberWhereInput {
  return {
    hiringTeamId: vacancy.hiringTeamId ?? '', status: 'ACTIVE', effectiveFrom: { lte: now },
    OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
    hiringTeam: { organizationId: vacancy.organizationId, status: 'ACTIVE' },
    user: { organizationId: vacancy.organizationId, status: 'ACTIVE' },
    permissions: { some: { permission: reviewPermission, revokedAt: null } },
  };
}

export function intakeHrFallback(vacancy: IntakeVacancy): Prisma.HrUserWhereInput {
  return {
    id: (vacancy.hiringTeamId === null || vacancy.intakeHrFallbackEnabled) ? vacancy.responsibleHrUserId ?? '' : '',
    organizationId: vacancy.organizationId, status: 'ACTIVE',
    roles: { some: { revokedAt: null, role: { organizationId: vacancy.organizationId, key: { in: stageOneHrRoles },
      ...(vacancy.hiringTeamId !== null ? {} : { permissions: { some: { permission: { organizationId: vacancy.organizationId, key: reviewPermission } } } }),
    } } },
  };
}

export async function findIntakeReviewer(db: IntakeStore, vacancy: IntakeVacancy, now: Date) {
  const membership = vacancy.hiringTeamId !== null && await db.hrHiringTeamMember.findFirst({
    where: intakeTeamMembership(vacancy, now), orderBy: [{ effectiveFrom: 'asc' }, { id: 'asc' }],
    select: { user: { select: { id: true, email: true } } },
  });
  if (membership) return { ...membership.user, route: 'TEAM' as const };
  if (vacancy.responsibleHrUserId && (vacancy.hiringTeamId === null || vacancy.intakeHrFallbackEnabled)) {
    const fallback = await db.hrUser.findFirst({ where: intakeHrFallback(vacancy), select: { id: true, email: true } });
    if (fallback) return { ...fallback, route: 'HR' as const };
  }
  const primary = await db.hrUser.findFirst({ where: {
    organizationId: vacancy.organizationId, status: 'ACTIVE', deletedAt: null, isPrimaryAdmin: true,
    ...(primaryAdminMfaSatisfied({ mfaEnabled: false }) ? {} : { mfaEnabled: true, mfaSecretEncrypted: { not: null } }),
    roles: { some: { revokedAt: null, role: { organizationId: vacancy.organizationId, key: 'ADMIN' } } },
  }, select: { id: true, email: true } });
  return primary ? { ...primary, route: 'PRIMARY_ADMIN' as const } : null;
}

export async function publicVacancyAvailability(db: IntakeStore, vacancy: IntakeVacancy, now: Date) {
  if (vacancy.status === 'PAUSED') return { available: false, label: 'Applications paused', reviewer: null } as const;
  if (vacancy.status === 'CANCELLED') return { available: false, label: 'Vacancy cancelled', reviewer: null } as const;
  if (!vacancy.publishedAt || !vacancy.careersVisible ||
      !isVacancyAcceptingApplications({ status: vacancy.status, opensAt: vacancy.opensAt, closesAt: vacancy.applicationDeadline, now })) {
    return { available: false, label: vacancy.status === 'FILLED' ? 'Filled' : 'Applications closed', reviewer: null } as const;
  }
  if (vacancy.filledOpenings >= vacancy.numberOfOpenings) return { available: false, label: 'Filled', reviewer: null } as const;
  if (vacancy.applicationLimit !== null) {
    const submissions = await db.jobApplication.count({ where: { organizationId: vacancy.organizationId, vacancyId: vacancy.id } });
    if (submissions >= vacancy.applicationLimit) return { available: false, label: 'Applications closed', reviewer: null } as const;
  }
  const reviewer = await findIntakeReviewer(db, vacancy, now);
  return reviewer ? { available: true, label: 'Open', reviewer } as const
    : { available: false, label: 'Applications unavailable', reviewer: null } as const;
}

export async function lockIntakeReviewGrant(tx: Prisma.TransactionClient, vacancy: IntakeVacancy, userId: string) {
  await tx.$queryRaw`SELECT p.id FROM "HrHiringTeamMemberPermission" p JOIN "HrHiringTeamMember" m ON m.id = p."memberId"
    WHERE m."hiringTeamId" = ${vacancy.hiringTeamId} AND m."userId" = ${userId}
      AND p.permission = ${reviewPermission} FOR SHARE OF p`;
}

/** Verify the chosen reviewer before committing an intake or same-case task. */
export async function verifyIntakeReviewer(tx: Prisma.TransactionClient, vacancy: IntakeVacancy,
  reviewer: NonNullable<Awaited<ReturnType<typeof findIntakeReviewer>>>, now: Date) {
  if (reviewer.route === 'TEAM') {
    await lockHiringTeamAuthority(tx, vacancy.organizationId, vacancy.id, reviewer.id);
    await lockIntakeReviewGrant(tx, vacancy, reviewer.id);
    if (await tx.hrHiringTeamMember.findFirst({ where: { ...intakeTeamMembership(vacancy, now), userId: reviewer.id }, select: { id: true } })) return;
  } else if (reviewer.route === 'HR') {
    await lockHrAccountEligibility(tx, vacancy.organizationId, reviewer.id);
    if (await tx.hrUser.findFirst({ where: intakeHrFallback(vacancy), select: { id: true } })) return;
  } else {
    if (await hasCurrentPrimaryAdminAuthority(tx, { organizationId: vacancy.organizationId, actorUserId: reviewer.id }, 'application.review')) return;
  }
  throw new CandidateIntakeUnavailable();
}

/** Serialize competing submissions, capacity/status updates and routing changes. */
export async function requireVacancyIntake(tx: Prisma.TransactionClient, vacancyId: string, organizationId: string, asOf?: Date) {
  await lockHrAuthority(tx, organizationId, vacancyId, true);
  const now = asOf ?? new Date();
  const vacancy = await tx.hrVacancy.findFirstOrThrow({ where: { id: vacancyId, organizationId } });
  const availability = await publicVacancyAvailability(tx, vacancy, now);
  if (!availability.available) throw new CandidateIntakeUnavailable();
  const reviewer = availability.reviewer;
  await verifyIntakeReviewer(tx, vacancy, reviewer, now);
  return { vacancy, reviewer };
}
