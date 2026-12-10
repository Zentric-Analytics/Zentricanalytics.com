import type { Prisma } from "@prisma/client";
import { appendHrAudit } from "../audit";
import { lockHrAccountEligibility } from "./hr-authority-lock";
import { currentIntakePolicy, currentStagingIntakeFixture, permitsReviewedStagingIntake, STAGING_EMAIL_OTP } from "./candidate-intake-policy";

type Tx = Prisma.TransactionClient;
type Actor = { organizationId: string; actorUserId: string };

async function lockStagingOwner(tx: Tx, actor: Actor) {
  if (!permitsReviewedStagingIntake() || currentStagingIntakeFixture()) {
    throw new Error("Reviewed staging intake requires the approved staging service, email safety configuration, and no active single-vacancy fixture.");
  }
  const rows = await tx.$queryRaw<{ organizationId: string }[]>`SELECT "organizationId" FROM "HrFinalHiringOwner"
    WHERE "organizationId" = ${actor.organizationId} FOR UPDATE`;
  if (rows.length !== 1) throw new Error("Company owner authority is not configured.");
  const owner = await tx.hrFinalHiringOwner.findUnique({ where: { organizationId: actor.organizationId } });
  if (!owner || owner.userId !== actor.actorUserId) throw new Error("Only the configured company owner can approve candidate intake.");
  await lockHrAccountEligibility(tx, actor.organizationId, actor.actorUserId);
  const user = await tx.hrUser.findFirst({ where: {
    id: actor.actorUserId, organizationId: actor.organizationId, status: "ACTIVE", deletedAt: null,
    mfaEnabled: true, mfaSecretEncrypted: { not: null },
    roles: { some: { revokedAt: null, role: { organizationId: actor.organizationId, key: { in: ["ADMIN", "HR_ADMIN"] },
      permissions: { some: { permission: { organizationId: actor.organizationId, key: "vacancy.publish" } } } } } },
  }, select: { id: true } });
  if (!user) throw new Error("An active authorized company owner with MFA is required.");
  return owner;
}

/** The owner explicitly approves this real, staging-only self-service email verification policy.
 * Never replace a current/future policy, auto-link historical identities, or
 * change production or email delivery authority. */
export async function approveReviewedStagingIntake(tx: Tx, actor: Actor) {
  const owner = await lockStagingOwner(tx, actor);
  const now = new Date();
  const existing = await currentIntakePolicy(tx, actor.organizationId, now);
  if (existing?.identityMode === STAGING_EMAIL_OTP) return existing;
  const conflict = await tx.hrCandidateIntakePolicy.findFirst({ where: {
    organizationId: actor.organizationId, revokedAt: null, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
  }, select: { id: true } });
  if (conflict) throw new Error("An existing or future intake policy requires reviewed reconciliation.");
  const latest = await tx.hrCandidateIntakePolicy.findFirst({ where: { organizationId: actor.organizationId }, orderBy: { version: "desc" }, select: { version: true } });
  const policy = await tx.hrCandidateIntakePolicy.create({ data: {
    organizationId: actor.organizationId, version: (latest?.version ?? 0) + 1,
    identityMode: STAGING_EMAIL_OTP, activeApplicationMode: "ONE_ACTIVE_PER_VACANCY",
    applicationLimitMode: "COMMITTED_APPLICATIONS", approvedByUserId: owner.userId, ownerRevision: owner.revision,
    approvedAt: now, effectiveFrom: now,
  } });
  await appendHrAudit(tx, { ...actor, entityType: "HrCandidateIntakePolicy", entityId: policy.id,
    action: "hr.recruitment.staging_intake.approved", newValues: { version: policy.version, mode: policy.identityMode } });
  return policy;
}

