import { randomBytes } from 'node:crypto';
import type { HrCandidateIntakePolicy, Prisma } from '@prisma/client';
import { sha256 } from '@/lib/security';
import { evaluateCandidateEmailOtpPolicy } from '@/lib/email-runtime-policy.mjs';
import {
  CandidateIntakeUnavailable,
  currentIntakePolicy,
  currentStagingIntakeFixture,
  lockIntakePolicy,
  STAGING_FIXTURE_PRIOR_PROOF,
  STAGING_EMAIL_OTP,
} from './candidate-intake-policy';

type Tx = Prisma.TransactionClient;
type IntakeReader = Pick<Tx, 'hrCandidateIntakePolicy' | 'hrFinalHiringOwner' | 'hrUser' | 'hrCandidateIdentityClaim'>;
const validToken = /^[0-9a-f]{64}$/i;
export const EMAIL_OTP_PROOF_ACTOR = 'SYSTEM_EMAIL_OTP';

/** This proves mailbox control, not legal identity. Bind evidence to the exact tenant and mailbox. */
export function stagingEmailProofReference(organizationId: string, email: string) {
  return `STAGING_EMAIL_OTP:${sha256(JSON.stringify([organizationId, email.trim().toLowerCase()]))}`;
}
export const INTAKE_SESSION_SECONDS = 20 * 60;

function carriesPriorProof(identity: {
  proofReference: string; proofedByUserId: string; provedAt: Date; policyId: string;
  applicant: { organizationId: string | null; email: string }; organizationId: string;
}, policy: HrCandidateIntakePolicy, now: Date, vacancyId?: string) {
  if (identity.policyId !== policy.id || identity.applicant.organizationId !== identity.organizationId) return false;
  if (policy.identityMode === 'SYNTHETIC_PRIOR_PROOF') {
    return identity.proofReference.startsWith('SYNTHETIC_M2:') && identity.applicant.email.toLowerCase().endsWith('.invalid');
  }
  if (policy.identityMode === STAGING_EMAIL_OTP) {
    return identity.proofReference === stagingEmailProofReference(identity.organizationId, identity.applicant.email) &&
      identity.proofedByUserId === EMAIL_OTP_PROOF_ACTOR &&
      identity.provedAt >= policy.approvedAt && identity.provedAt >= policy.effectiveFrom && identity.provedAt <= now &&
      !identity.applicant.email.toLowerCase().endsWith('.invalid') &&
      evaluateCandidateEmailOtpPolicy(process.env, identity.applicant.email).decision === 'ALLOW';
  }
  if (policy.identityMode !== STAGING_FIXTURE_PRIOR_PROOF) return false;
  const fixture = currentStagingIntakeFixture(process.env, now);
  return Boolean(fixture && fixture.organizationId === identity.organizationId && fixture.vacancyId === vacancyId &&
    identity.proofReference === `STAGING_FIXTURE:${fixture.vacancyId}` &&
    identity.proofedByUserId === policy.approvedByUserId && identity.provedAt >= policy.approvedAt &&
    identity.provedAt >= policy.effectiveFrom && identity.provedAt <= now &&
    identity.applicant.email.trim().toLowerCase() === fixture.email);
}

export async function redeemCandidateIntakeClaim(tx: Tx, accessKey: string, organizationId: string, now = new Date(), vacancyId?: string) {
  if (!validToken.test(accessKey)) throw new CandidateIntakeUnavailable();
  const policy = await lockIntakePolicy(tx, organizationId, now, vacancyId);
  // Self-service email OTP sessions can only be issued by successful OTP verification.
  if (policy.identityMode === STAGING_EMAIL_OTP) throw new CandidateIntakeUnavailable();
  const claim = await tx.hrCandidateIdentityClaim.findFirst({
    where: { claimDigest: sha256(accessKey), consumedAt: null, revokedAt: null, expiresAt: { gt: now },
      identity: { organizationId, policyId: policy.id, revokedAt: null, provedAt: { lte: now } } },
    include: { identity: { include: { applicant: true } } },
  });
  if (!claim || !carriesPriorProof(claim.identity, policy, now, vacancyId)) throw new CandidateIntakeUnavailable();
  const sessionToken = randomBytes(32).toString('hex');
  const sessionExpiresAt = new Date(Math.min(claim.expiresAt.getTime(), now.getTime() + INTAKE_SESSION_SECONDS * 1000));
  const result = await tx.hrCandidateIdentityClaim.updateMany({
    where: { id: claim.id, consumedAt: null, revokedAt: null, expiresAt: { gt: now } },
    data: { consumedAt: now, sessionDigest: sha256(sessionToken), sessionExpiresAt },
  });
  if (result.count !== 1) throw new CandidateIntakeUnavailable();
  return sessionToken;
}

export async function readVerifiedCandidateIntake(
  db: IntakeReader, organizationId: string, sessionToken: string, now = new Date(), vacancyId?: string,
) {
  if (!validToken.test(sessionToken)) return null;
  const policy = await currentIntakePolicy(db, organizationId, now, vacancyId);
  if (!policy) return null;
  const claim = await db.hrCandidateIdentityClaim.findFirst({
    where: { sessionDigest: sha256(sessionToken), revokedAt: null, consumedAt: { not: null }, sessionExpiresAt: { gt: now },
      identity: { organizationId, policyId: policy.id, revokedAt: null, provedAt: { lte: now } } },
    include: { identity: { include: { applicant: true } } },
  });
  if (!claim || !carriesPriorProof(claim.identity, policy, now, vacancyId)) return null;
  return { claimId: claim.id, identity: claim.identity, policy };
}

export async function lockVerifiedCandidateIntake(tx: Tx, organizationId: string, sessionToken: string, vacancyId?: string) {
  if (!validToken.test(sessionToken)) throw new CandidateIntakeUnavailable();
  const policy = await lockIntakePolicy(tx, organizationId, new Date(), vacancyId);
  const scope = await readVerifiedCandidateIntake(tx, organizationId, sessionToken, new Date(), vacancyId);
  if (!scope || scope.policy.id !== policy.id) throw new CandidateIntakeUnavailable();
  await tx.$queryRaw`SELECT id FROM "HrCandidateIdentity" WHERE id = ${scope.identity.id} AND "organizationId" = ${organizationId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "HrCandidateIdentityClaim" WHERE id = ${scope.claimId} AND "identityId" = ${scope.identity.id} FOR SHARE`;
  const current = await readVerifiedCandidateIntake(tx, organizationId, sessionToken, new Date(), vacancyId);
  if (!current || current.identity.id !== scope.identity.id || current.policy.id !== policy.id) throw new CandidateIntakeUnavailable();
  return current;
}
