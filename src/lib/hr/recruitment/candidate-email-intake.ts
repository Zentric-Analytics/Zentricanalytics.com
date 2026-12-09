import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { randomDigits, sha256 } from "@/lib/security";
import { sealHrCredential, unsealHrCredential } from "@/lib/hr/auth/crypto";
import { evaluateCandidateEmailOtpPolicy } from "@/lib/email-runtime-policy.mjs";
import { appendHrAudit } from "../audit";
import { CandidateIntakeUnavailable, lockIntakePolicy, STAGING_EMAIL_OTP } from "./candidate-intake-policy";
import { EMAIL_OTP_PROOF_ACTOR, INTAKE_SESSION_SECONDS, stagingEmailProofReference } from "./candidate-intake-identity";
import { nextRecruitmentPublicNumber } from "./public-number";
import { requireVacancyIntake } from "./vacancy-intake";

export const EMAIL_OTP_SECONDS = 10 * 60;
export const emailIntakeDetails = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  consent: z.literal("on"),
});
const challengeSchema = emailIntakeDetails.extend({
  organizationId: z.string().cuid(), vacancyId: z.string().cuid(), policyId: z.string().min(1).max(128),
  nonce: z.string().regex(/^[0-9a-f]{64}$/), codeDigest: z.string().regex(/^[0-9a-f]{64}$/),
  issuedAt: z.number().int(), expiresAt: z.number().int(),
});
type Challenge = z.infer<typeof challengeSchema>;
type Details = z.infer<typeof emailIntakeDetails>;

function secret(purpose: string) {
  const key = process.env.AUTH_SECRET ?? "";
  if (key.length < 32) throw new CandidateIntakeUnavailable();
  return createHmac("sha256", key).update("candidate-email-intake:v1:" + purpose).digest("hex");
}
function codeDigest(nonce: string, code: string) {
  return createHmac("sha256", secret("otp")).update(nonce + ":" + code).digest("hex");
}
export function createEmailIntakeChallenge(details: Details, scope: { organizationId: string; vacancyId: string; policyId: string }, now = new Date()) {
  const nonce = randomBytes(32).toString("hex");
  const code = randomDigits();
  const challenge = challengeSchema.parse({ ...details, ...scope, nonce, codeDigest: codeDigest(nonce, code),
    issuedAt: now.getTime(), expiresAt: now.getTime() + EMAIL_OTP_SECONDS * 1000 });
  return { nonce, code, envelope: sealHrCredential(JSON.stringify(challenge), secret("cookie")) };
}
export function readEmailIntakeChallenge(envelope: string, now = new Date()): Challenge | null {
  if (!envelope || envelope.length > 3500) return null;
  try {
    const parsed = challengeSchema.safeParse(JSON.parse(unsealHrCredential(envelope, secret("cookie"))));
    if (!parsed.success) return null;
    const c = parsed.data;
    if (c.issuedAt > now.getTime() || c.expiresAt <= now.getTime() ||
        c.expiresAt - c.issuedAt !== EMAIL_OTP_SECONDS * 1000) return null;
    return c;
  } catch { return null; }
}
export function emailIntakeCodeMatches(c: Challenge, code: string) {
  return /^\d{6}$/.test(code) && timingSafeEqual(Buffer.from(c.codeDigest, "hex"), Buffer.from(codeDigest(c.nonce, code), "hex"));
}

/** Only after successful mailbox verification. The nonce digest is a durable,
 * unique consumed claim. No OTP, raw session token or challenge is stored.
 * Email-keyed transaction lock + unique proof reference prevent duplicate identity
 * creation; historical records are never silently linked or overwritten. */
export async function verifyEmailIntakeChallenge(tx: Prisma.TransactionClient, envelope: string, code: string,
  scope: { organizationId: string; vacancyId: string }, now = new Date()) {
  const c = readEmailIntakeChallenge(envelope, now);
  if (!c || c.organizationId !== scope.organizationId || c.vacancyId !== scope.vacancyId ||
      !emailIntakeCodeMatches(c, code) || c.email.endsWith(".invalid") ||
      evaluateCandidateEmailOtpPolicy(process.env, c.email).decision !== "ALLOW") throw new CandidateIntakeUnavailable();
  const policy = await lockIntakePolicy(tx, scope.organizationId, now, scope.vacancyId);
  if (policy.identityMode !== STAGING_EMAIL_OTP || policy.id !== c.policyId ||
      c.issuedAt < policy.approvedAt.getTime() || c.issuedAt < policy.effectiveFrom.getTime()) throw new CandidateIntakeUnavailable();

  const proofReference = stagingEmailProofReference(scope.organizationId, c.email);
  const claimDigest = sha256("email-otp:" + c.nonce);
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${proofReference}, 0))::text`;
  if (await tx.hrCandidateIdentityClaim.findUnique({ where: { claimDigest }, select: { id: true } })) throw new CandidateIntakeUnavailable();
  const matches = await tx.applicant.findMany({ where: { AND: [
    { OR: [{ organizationId: scope.organizationId }, { organizationId: null }] },
    { OR: [{ email: { equals: c.email, mode: "insensitive" } }, { normalizedEmail: c.email }] },
  ] }, include: { candidateIdentity: true }, take: 2 });
  if (matches.length > 1) throw new CandidateIntakeUnavailable();
  const existing = matches[0];
  let identityId: string;
  if (existing) {
    const identity = existing.candidateIdentity;
    if (existing.organizationId !== scope.organizationId || !identity || identity.organizationId !== scope.organizationId ||
        identity.policyId !== policy.id || identity.revokedAt || identity.proofReference !== proofReference ||
        identity.proofedByUserId !== EMAIL_OTP_PROOF_ACTOR || identity.provedAt < policy.approvedAt ||
        identity.provedAt < policy.effectiveFrom || identity.provedAt > now ||
        existing.email.trim().toLowerCase() !== c.email ||
        existing.firstName !== c.firstName || existing.lastName !== c.lastName) throw new CandidateIntakeUnavailable();
    identityId = identity.id;
    await tx.$queryRaw`SELECT id FROM "HrCandidateIdentity" WHERE id = ${identityId} AND "organizationId" = ${scope.organizationId} FOR UPDATE`;
    const current = await tx.hrCandidateIdentity.findFirst({ where: { id: identityId, organizationId: scope.organizationId,
      policyId: policy.id, revokedAt: null, proofReference, proofedByUserId: EMAIL_OTP_PROOF_ACTOR,
      applicant: { organizationId: scope.organizationId, email: existing.email, firstName: c.firstName, lastName: c.lastName } } });
    if (!current) throw new CandidateIntakeUnavailable();
  } else {
    const applicant = await tx.applicant.create({ data: {
      organizationId: scope.organizationId, applicantNumber: await nextRecruitmentPublicNumber(tx, "APPLICANT", now),
      firstName: c.firstName, lastName: c.lastName, fullName: c.firstName + " " + c.lastName,
      email: c.email, normalizedEmail: c.email,
    } });
    const identity = await tx.hrCandidateIdentity.create({ data: {
      organizationId: scope.organizationId, applicantId: applicant.id, policyId: policy.id, proofReference,
      proofedByUserId: EMAIL_OTP_PROOF_ACTOR, provedAt: now,
    } });
    identityId = identity.id;
  }
  await requireVacancyIntake(tx, scope.vacancyId, scope.organizationId);
  // Recheck wall-clock expiry after lock waits and before session creation.
  const consumedAt = new Date();
  if (consumedAt.getTime() >= c.expiresAt || (policy.effectiveTo && policy.effectiveTo <= consumedAt)) throw new CandidateIntakeUnavailable();
  const sessionToken = randomBytes(32).toString("hex");
  const sessionExpiresAt = new Date(Math.min(consumedAt.getTime() + INTAKE_SESSION_SECONDS * 1000, policy.effectiveTo?.getTime() ?? Infinity));
  const claim = await tx.hrCandidateIdentityClaim.create({ data: {
    identityId, claimDigest, expiresAt: new Date(c.expiresAt), consumedAt,
    sessionDigest: sha256(sessionToken), sessionExpiresAt,
  } });
  await appendHrAudit(tx, { organizationId: scope.organizationId, entityType: "HrCandidateIdentityClaim", entityId: claim.id,
    action: "hr.recruitment.candidate_email.verified", newValues: { policyId: policy.id, vacancyId: scope.vacancyId, method: "EMAIL_OTP" },
    reason: "Candidate verified mailbox control for Stage 1; legal identity review remains separate." });
  return sessionToken;
}
