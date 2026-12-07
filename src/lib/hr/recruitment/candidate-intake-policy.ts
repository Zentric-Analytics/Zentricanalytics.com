import type { Prisma } from '@prisma/client';

type PolicyStore = Pick<Prisma.TransactionClient, 'hrCandidateIntakePolicy' | 'hrFinalHiringOwner' | 'hrUser'>;

export function permitsSyntheticIntake(environment = process.env) {
  if (environment.MISSION2_DISPOSABLE !== '1' || environment.APP_ENV !== 'test') return false;
  try {
    const app = new URL(environment.APP_BASE_URL ?? '');
    const database = new URL(environment.DATABASE_URL ?? '');
    return app.origin === 'http://127.0.0.1:3186' && app.pathname === '/' &&
      ['postgresql:', 'postgres:'].includes(database.protocol) && database.hostname === '127.0.0.1' &&
      database.port === '55448' && database.pathname === '/zentric_m2_acceptance' &&
      database.username === 'zentric_m2_app';
  } catch {
    return false;
  }
}

export class CandidateIntakeUnavailable extends Error {
  constructor() { super('Applications cannot be accepted for this vacancy.'); }
}

export async function currentIntakePolicy(db: PolicyStore, organizationId: string, now: Date) {
  if (!permitsSyntheticIntake()) return null;
  const [owner, policies] = await Promise.all([
    db.hrFinalHiringOwner.findUnique({ where: { organizationId } }),
    db.hrCandidateIntakePolicy.findMany({
      where: { organizationId, revokedAt: null, approvedAt: { lte: now }, effectiveFrom: { lte: now },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
      take: 2,
    }),
  ]);
  const policy = policies.length === 1 ? policies[0] : null;
  if (!owner || !policy || owner.userId !== policy.approvedByUserId || owner.revision !== policy.ownerRevision ||
      policy.identityMode !== 'SYNTHETIC_PRIOR_PROOF' || policy.activeApplicationMode !== 'ONE_ACTIVE_PER_VACANCY') return null;
  if (!await db.hrUser.findFirst({ where: { id: owner.userId, organizationId, status: 'ACTIVE', deletedAt: null }, select: { id: true } })) return null;
  return policy;
}

export async function lockIntakePolicy(tx: Prisma.TransactionClient, organizationId: string, now: Date) {
  await tx.$queryRaw`SELECT "organizationId" FROM "HrFinalHiringOwner" WHERE "organizationId" = ${organizationId} FOR SHARE`;
  await tx.$queryRaw`SELECT id FROM "HrCandidateIntakePolicy"
    WHERE "organizationId" = ${organizationId} ORDER BY id FOR SHARE`;
  const policy = await currentIntakePolicy(tx, organizationId, now);
  if (!policy) throw new CandidateIntakeUnavailable();
  await tx.$queryRaw`SELECT id FROM "HrUser" WHERE id = ${policy.approvedByUserId} AND "organizationId" = ${organizationId} FOR SHARE`;
  if ((await currentIntakePolicy(tx, organizationId, now))?.id !== policy.id) throw new CandidateIntakeUnavailable();
  return policy;
}
