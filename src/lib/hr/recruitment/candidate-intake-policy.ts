import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { evaluateRuntimeEmailPolicy, permitsOpenStagingCandidateOtpDelivery } from '@/lib/email-runtime-policy.mjs';

type PolicyStore = Pick<Prisma.TransactionClient, 'hrCandidateIntakePolicy' | 'hrFinalHiringOwner' | 'hrUser'>;
export const STAGING_FIXTURE_PRIOR_PROOF = 'STAGING_FIXTURE_PRIOR_PROOF';
export const STAGING_EMAIL_OTP = 'STAGING_EMAIL_OTP';

/** Owner-approved self-service email verification is distinct from a synthetic fixture.
 * Keep the deployment binding and allowlisted default; explicitly configured open
 * recipients are confined to newly requested candidate OTP messages. */
export function permitsReviewedStagingIntake(environment: Readonly<Record<string, string | undefined>> = process.env) {
  if (environment.APP_ENV !== 'staging' || environment.RENDER !== 'true' ||
      environment.IS_PULL_REQUEST !== 'false' || environment.RENDER_SERVICE_ID !== 'srv-d8s6ovvavr4c73fctksg' ||
      environment.RENDER_SERVICE_TYPE !== 'web' || environment.RENDER_GIT_REPO_SLUG !== 'Zentric-Analytics/Zentricanalytics.com' ||
      environment.RENDER_GIT_BRANCH !== 'dev' || !['https://staging.zentricanalytics.com', 'https://staging.zentricanalytics.com/'].includes(environment.APPLICATION_BASE_URL ?? '') ||
      environment.EMAIL_PROVIDER !== 'resend' || !environment.RESEND_API_KEY?.trim() || (environment.AUTH_SECRET?.length ?? 0) < 32) return false;
  if (environment.STAGING_CANDIDATE_EMAIL_OTP_OPEN_RECIPIENTS === 'true') return permitsOpenStagingCandidateOtpDelivery(environment);
  try {
    const allowlist: unknown = JSON.parse(environment.STAGING_EMAIL_RECIPIENT_ALLOWLIST ?? '[]');
    return Array.isArray(allowlist) && allowlist.some(email => typeof email === 'string' &&
      !email.toLowerCase().endsWith('.invalid') && evaluateRuntimeEmailPolicy(environment, email).decision === 'ALLOW');
  } catch { return false; }
}

const stagingIntakeFixtureSchema = z.strictObject({
  organizationId: z.string().cuid(),
  vacancyId: z.string().cuid(),
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  expiresAt: z.iso.datetime().transform(value => new Date(value)),
});

export function currentStagingIntakeFixture(environment: Readonly<Record<string, string | undefined>> = process.env, now = new Date()) {
  const raw = environment.HR_STAGING_INTAKE_FIXTURE;
  if (environment.APP_ENV !== 'staging' || environment.EMAIL_PROVIDER !== 'resend' ||
      !environment.RESEND_API_KEY?.trim() || !raw || raw.length > 1024) return null;
  let input: unknown;
  try { input = JSON.parse(raw); } catch { return null; }
  const result = stagingIntakeFixtureSchema.safeParse(input);
  if (!result.success) return null;
  const fixture = result.data;
  if (fixture.expiresAt <= now || fixture.email.endsWith('.invalid') ||
      evaluateRuntimeEmailPolicy(environment, fixture.email).decision !== 'ALLOW') return null;
  return fixture;
}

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

export async function currentIntakePolicy(db: PolicyStore, organizationId: string, now: Date, vacancyId?: string) {
  const disposable = permitsSyntheticIntake();
  const fixture = disposable ? null : currentStagingIntakeFixture(process.env, now);
  if (fixture && (fixture.organizationId !== organizationId || fixture.vacancyId !== vacancyId)) return null;
  if (!disposable && !fixture && !permitsReviewedStagingIntake()) return null;
  const identityMode = disposable ? 'SYNTHETIC_PRIOR_PROOF' : fixture ? STAGING_FIXTURE_PRIOR_PROOF : STAGING_EMAIL_OTP;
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
      policy.identityMode !== identityMode || policy.activeApplicationMode !== 'ONE_ACTIVE_PER_VACANCY') return null;
  if (fixture && (!policy.effectiveTo || policy.effectiveTo > fixture.expiresAt || policy.reapplicationMode || policy.appealMode)) return null;
  if (identityMode === STAGING_EMAIL_OTP &&
      (policy.applicationLimitMode !== 'COMMITTED_APPLICATIONS' || policy.reapplicationMode || policy.appealMode)) return null;
  if (!await db.hrUser.findFirst({ where: { id: owner.userId, organizationId, status: 'ACTIVE', deletedAt: null,
    ...(identityMode === STAGING_EMAIL_OTP ? { mfaEnabled: true, mfaSecretEncrypted: { not: null } } : {}) }, select: { id: true } })) return null;
  return policy;
}

export async function lockIntakePolicy(tx: Prisma.TransactionClient, organizationId: string, now: Date, vacancyId?: string) {
  await tx.$queryRaw`SELECT "organizationId" FROM "HrFinalHiringOwner" WHERE "organizationId" = ${organizationId} FOR SHARE`;
  await tx.$queryRaw`SELECT id FROM "HrCandidateIntakePolicy"
    WHERE "organizationId" = ${organizationId} ORDER BY id FOR SHARE`;
  const policy = await currentIntakePolicy(tx, organizationId, now, vacancyId);
  if (!policy) throw new CandidateIntakeUnavailable();
  await tx.$queryRaw`SELECT id FROM "HrUser" WHERE id = ${policy.approvedByUserId} AND "organizationId" = ${organizationId} FOR SHARE`;
  if ((await currentIntakePolicy(tx, organizationId, now, vacancyId))?.id !== policy.id) throw new CandidateIntakeUnavailable();
  return policy;
}
