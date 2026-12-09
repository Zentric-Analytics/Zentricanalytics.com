import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { sha256 } from "@/lib/security";
import { evaluateRuntimeEmailPolicy } from "@/lib/email-runtime-policy.mjs";
import { appendHrAudit } from "../audit";
import { lockHrAccountEligibility } from "./hr-authority-lock";
import { nextRecruitmentPublicNumber } from "./public-number";
import { currentIntakePolicy, currentStagingIntakeFixture, permitsReviewedStagingIntake, STAGING_REVIEWED_PRIOR_PROOF } from "./candidate-intake-policy";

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
  if (!owner || owner.userId !== actor.actorUserId) throw new Error("Only the configured company owner can approve or verify candidate intake.");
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

/** The owner explicitly approves this real, staging-only prior-proof policy.
 * Never replace a current/future policy, auto-link historical identities, or
 * change production or email delivery authority. */
export async function approveReviewedStagingIntake(tx: Tx, actor: Actor) {
  const owner = await lockStagingOwner(tx, actor);
  const now = new Date();
  const existing = await currentIntakePolicy(tx, actor.organizationId, now);
  if (existing?.identityMode === STAGING_REVIEWED_PRIOR_PROOF) return existing;
  const conflict = await tx.hrCandidateIntakePolicy.findFirst({ where: {
    organizationId: actor.organizationId, revokedAt: null, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
  }, select: { id: true } });
  if (conflict) throw new Error("An existing or future intake policy requires reviewed reconciliation.");
  const latest = await tx.hrCandidateIntakePolicy.findFirst({ where: { organizationId: actor.organizationId }, orderBy: { version: "desc" }, select: { version: true } });
  const policy = await tx.hrCandidateIntakePolicy.create({ data: {
    organizationId: actor.organizationId, version: (latest?.version ?? 0) + 1,
    identityMode: STAGING_REVIEWED_PRIOR_PROOF, activeApplicationMode: "ONE_ACTIVE_PER_VACANCY",
    applicationLimitMode: "COMMITTED_APPLICATIONS", approvedByUserId: owner.userId, ownerRevision: owner.revision,
    approvedAt: now, effectiveFrom: now,
  } });
  await appendHrAudit(tx, { ...actor, entityType: "HrCandidateIntakePolicy", entityId: policy.id,
    action: "hr.recruitment.staging_intake.approved", newValues: { version: policy.version, mode: policy.identityMode } });
  return policy;
}

const candidateInput = z.object({
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  verified: z.literal(true),
});

/** Owner attests independently verified identity and mailbox control.
 * The returned random key is displayed once to the authorized owner for secure
 * direct handoff; only its digest is persisted. No automatic email is sent. */
export async function issueReviewedStagingCandidateKey(tx: Tx, actor: Actor, raw: z.input<typeof candidateInput>) {
  await lockStagingOwner(tx, actor);
  const input = candidateInput.parse(raw);
  if (input.email.endsWith(".invalid") || evaluateRuntimeEmailPolicy(process.env, input.email).decision !== "ALLOW") {
    throw new Error("This candidate mailbox is not permitted by the staging email safety policy.");
  }
  const now = new Date();
  const policy = await currentIntakePolicy(tx, actor.organizationId, now);
  if (!policy || policy.identityMode !== STAGING_REVIEWED_PRIOR_PROOF) throw new Error("Approve reviewed staging intake first.");
  // The owner row lock serializes candidate registration and key rotation.
  // Do not automatically merge, bind, or alter any historical applicant.
  const matches = await tx.applicant.findMany({ where: { AND: [
    { OR: [{ organizationId: actor.organizationId }, { organizationId: null }] },
    { OR: [{ email: { equals: input.email, mode: "insensitive" } }, { normalizedEmail: input.email }] },
  ] }, include: { candidateIdentity: true }, take: 2 });
  if (matches.length > 1) throw new Error("Candidate identity requires reviewed reconciliation.");
  const existing = matches[0];
  let identityId: string;
  if (existing) {
    const identity = existing.candidateIdentity;
    if (existing.organizationId !== actor.organizationId || !identity || identity.organizationId !== actor.organizationId ||
        identity.policyId !== policy.id || identity.revokedAt || identity.proofedByUserId !== actor.actorUserId ||
        !/^STAGING_REVIEWED:[0-9a-f]{64}$/.test(identity.proofReference) ||
        identity.provedAt < policy.approvedAt || identity.provedAt < policy.effectiveFrom || identity.provedAt > now ||
        existing.firstName !== input.firstName || existing.lastName !== input.lastName ||
        existing.email.trim().toLowerCase() !== input.email) {
      throw new Error("Existing candidate identity requires reviewed reconciliation; no historical record was changed.");
    }
    identityId = identity.id;
    await tx.$queryRaw`SELECT id FROM "HrCandidateIdentity" WHERE id = ${identityId} AND "organizationId" = ${actor.organizationId} FOR UPDATE`;
    const current = await tx.hrCandidateIdentity.findFirst({ where: { id: identityId, organizationId: actor.organizationId, revokedAt: null, policyId: policy.id } });
    if (!current) throw new Error("Candidate identity changed. Reload and review.");
    await tx.hrCandidateIdentityClaim.updateMany({ where: { identityId, revokedAt: null }, data: { revokedAt: now } });
  } else {
    const applicant = await tx.applicant.create({ data: {
      organizationId: actor.organizationId, applicantNumber: await nextRecruitmentPublicNumber(tx, "APPLICANT", now),
      firstName: input.firstName, lastName: input.lastName, fullName: input.firstName + " " + input.lastName,
      email: input.email, normalizedEmail: input.email,
    } });
    const identity = await tx.hrCandidateIdentity.create({ data: {
      organizationId: actor.organizationId, applicantId: applicant.id, policyId: policy.id,
      proofReference: "STAGING_REVIEWED:" + randomBytes(32).toString("hex"), proofedByUserId: actor.actorUserId, provedAt: now,
    } });
    identityId = identity.id;
  }
  const key = randomBytes(32).toString("hex");
  const expiresAt = new Date(Math.min(now.getTime() + 24 * 60 * 60 * 1000, policy.effectiveTo?.getTime() ?? Infinity));
  const claim = await tx.hrCandidateIdentityClaim.create({ data: { identityId, claimDigest: sha256(key), expiresAt } });
  await appendHrAudit(tx, { ...actor, entityType: "HrCandidateIdentityClaim", entityId: claim.id,
    action: "hr.recruitment.staging_candidate_key.issued", newValues: { policyId: policy.id, expiresAt: expiresAt.toISOString(), reissued: Boolean(existing) },
    reason: "Owner confirmed prior candidate identity and mailbox verification" });
  return { key, expiresAt: expiresAt.toISOString() };
}
