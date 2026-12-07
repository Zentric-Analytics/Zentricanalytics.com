import { randomBytes } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { sha256 } from '@/lib/security';
import { CandidateIntakeUnavailable, currentIntakePolicy, lockIntakePolicy } from './candidate-intake-policy';

type Tx = Prisma.TransactionClient;
type IntakeReader = Pick<Tx, 'hrCandidateIntakePolicy' | 'hrFinalHiringOwner' | 'hrUser' | 'hrCandidateIdentityClaim'>;
const validToken = /^[0-9a-f]{64}$/i;
export const INTAKE_SESSION_SECONDS = 20 * 60;

function carriesSyntheticProof(identity: {
  proofReference: string; policyId: string; applicant: { organizationId: string | null; email: string }; organizationId: string;
}, policyId: string) {
  return identity.policyId === policyId && identity.proofReference.startsWith('SYNTHETIC_M2:') &&
    identity.applicant.organizationId === identity.organizationId && identity.applicant.email.toLowerCase().endsWith('.invalid');
}

export async function redeemCandidateIntakeClaim(tx: Tx, accessKey: string, organizationId: string, now = new Date()) {
  if (!validToken.test(accessKey)) throw new CandidateIntakeUnavailable();
  const policy = await lockIntakePolicy(tx, organizationId, now);
  const claim = await tx.hrCandidateIdentityClaim.findFirst({
    where: { claimDigest: sha256(accessKey), consumedAt: null, revokedAt: null, expiresAt: { gt: now },
      identity: { organizationId, policyId: policy.id, revokedAt: null, provedAt: { lte: now } } },
    include: { identity: { include: { applicant: true } } },
  });
  if (!claim || !carriesSyntheticProof(claim.identity, policy.id)) throw new CandidateIntakeUnavailable();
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
  db: IntakeReader, organizationId: string, sessionToken: string, now = new Date(),
) {
  if (!validToken.test(sessionToken)) return null;
  const policy = await currentIntakePolicy(db, organizationId, now);
  if (!policy) return null;
  const claim = await db.hrCandidateIdentityClaim.findFirst({
    where: { sessionDigest: sha256(sessionToken), revokedAt: null, consumedAt: { not: null }, sessionExpiresAt: { gt: now },
      identity: { organizationId, policyId: policy.id, revokedAt: null, provedAt: { lte: now } } },
    include: { identity: { include: { applicant: true } } },
  });
  if (!claim || !carriesSyntheticProof(claim.identity, policy.id)) return null;
  return { claimId: claim.id, identity: claim.identity, policy };
}

export async function lockVerifiedCandidateIntake(tx: Tx, organizationId: string, sessionToken: string) {
  if (!validToken.test(sessionToken)) throw new CandidateIntakeUnavailable();
  const policy = await lockIntakePolicy(tx, organizationId, new Date());
  const scope = await readVerifiedCandidateIntake(tx, organizationId, sessionToken);
  if (!scope || scope.policy.id !== policy.id) throw new CandidateIntakeUnavailable();
  await tx.$queryRaw`SELECT id FROM "HrCandidateIdentity" WHERE id = ${scope.identity.id} AND "organizationId" = ${organizationId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "HrCandidateIdentityClaim" WHERE id = ${scope.claimId} AND "identityId" = ${scope.identity.id} FOR SHARE`;
  const current = await readVerifiedCandidateIntake(tx, organizationId, sessionToken);
  if (!current || current.identity.id !== scope.identity.id || current.policy.id !== policy.id) throw new CandidateIntakeUnavailable();
  return current;
}
