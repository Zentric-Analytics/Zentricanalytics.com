import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { currentIntakePolicy, permitsReviewedStagingIntake, STAGING_EMAIL_OTP } from "../src/lib/hr/recruitment/candidate-intake-policy";
import { readVerifiedCandidateIntake, redeemCandidateIntakeClaim, EMAIL_OTP_PROOF_ACTOR, stagingEmailProofReference } from "../src/lib/hr/recruitment/candidate-intake-identity";
import { approveReviewedStagingIntake } from "../src/lib/hr/recruitment/staging-reviewed-intake";
import { sha256 } from "../src/lib/security";
import { createEmailIntakeChallenge, readEmailIntakeChallenge, emailIntakeCodeMatches, verifyEmailIntakeChallenge } from "../src/lib/hr/recruitment/candidate-email-intake";
import { requireVacancyIntake } from "../src/lib/hr/recruitment/vacancy-intake";
import { appendHrAudit } from "../src/lib/hr/audit";

vi.mock("../src/lib/hr/audit", () => ({ appendHrAudit: vi.fn() }));
vi.mock("../src/lib/hr/recruitment/hr-authority-lock", () => ({ lockHrAccountEligibility: vi.fn() }));
vi.mock("../src/lib/hr/recruitment/public-number", () => ({ nextRecruitmentPublicNumber: vi.fn().mockResolvedValue("APP-2026-000001") }));
vi.mock("../src/lib/hr/recruitment/vacancy-intake", () => ({ requireVacancyIntake: vi.fn().mockResolvedValue({}) }));

const organizationId = "c" + "o".repeat(24);
const vacancyId = "c" + "v".repeat(24);
const anotherVacancy = "c" + "w".repeat(24);
const email = "reviewed-candidate@example.com";
const now = new Date("2026-12-09T10:00:00Z");
const environment = {
  NODE_ENV: "production", APP_ENV: "staging", RENDER: "true", IS_PULL_REQUEST: "false",
  RENDER_SERVICE_ID: "srv-d8s6ovvavr4c73fctksg", RENDER_SERVICE_TYPE: "web",
  RENDER_GIT_REPO_SLUG: "Zentric-Analytics/Zentricanalytics.com", RENDER_GIT_BRANCH: "dev",
  APPLICATION_BASE_URL: "https://staging.zentricanalytics.com", EMAIL_PROVIDER: "resend",
  RESEND_API_KEY: "offline-test-placeholder", STAGING_EMAIL_RECIPIENT_ALLOWLIST: JSON.stringify([email]),
  HR_STAGING_INTAKE_FIXTURE: "", MISSION2_DISPOSABLE: "", HR_WORKERS_ENABLED: "false", HR_STAGING_RELEASE_PHASE: "shared-default", STAGING_CANDIDATE_EMAIL_OTP_OPEN_RECIPIENTS: "false", AUTH_SECRET: "offline-only-auth-secret-for-otp-tests-123456789",
};
const policy = {
  id: "policy", organizationId, version: 1, approvedByUserId: "owner", ownerRevision: 1,
  identityMode: STAGING_EMAIL_OTP, activeApplicationMode: "ONE_ACTIVE_PER_VACANCY",
  applicationLimitMode: "COMMITTED_APPLICATIONS", approvedAt: new Date("2026-12-09T09:00:00Z"),
  effectiveFrom: new Date("2026-12-09T09:00:00Z"), effectiveTo: null, reapplicationMode: null, appealMode: null,
};
const applicant = { id: "applicant", organizationId, email, firstName: "Verified", lastName: "Candidate" };
const identity = { id: "identity", organizationId, applicantId: applicant.id, policyId: policy.id,
  proofReference: stagingEmailProofReference(organizationId, email), proofedByUserId: EMAIL_OTP_PROOF_ACTOR, provedAt: now, revokedAt: null, applicant };
const token = "a".repeat(64);
const actor = { organizationId, actorUserId: "owner" };
const input = { firstName: applicant.firstName, lastName: applicant.lastName, email, consent: "on" as const };

function store() {
  const db = {
    $queryRaw: vi.fn().mockResolvedValue([{ organizationId }]),
    hrFinalHiringOwner: { findUnique: vi.fn().mockResolvedValue({ userId: "owner", revision: 1 }) },
    hrCandidateIntakePolicy: { findMany: vi.fn().mockResolvedValue([policy]), findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue(policy) },
    hrUser: { findFirst: vi.fn().mockResolvedValue({ id: "owner" }) },
    applicant: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn().mockResolvedValue(applicant) },
    hrCandidateIdentity: { create: vi.fn().mockResolvedValue(identity), findFirst: vi.fn().mockResolvedValue(identity) },
    hrCandidateIdentityClaim: {
      findUnique: vi.fn().mockResolvedValue(null),
      findFirst: vi.fn().mockResolvedValue({ id: "claim", expiresAt: new Date("2026-12-10T10:00:00Z"), identity }),
      create: vi.fn().mockResolvedValue({ id: "claim" }), updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
  return { db, tx: db as unknown as Prisma.TransactionClient };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireVacancyIntake).mockResolvedValue({} as never);
  for (const [key, value] of Object.entries(environment)) vi.stubEnv(key, value);
  vi.useFakeTimers();
  vi.setSystemTime(now);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("reviewed staging candidate intake without a single vacancy fixture", () => {
  it("retains the explicit deployment and email safeguards", () => {
    expect(permitsReviewedStagingIntake(environment)).toBe(true);
    for (const [key, value] of [
      ["APP_ENV", "production"], ["RENDER_SERVICE_ID", "production"], ["RENDER_GIT_BRANCH", "main"],
      ["IS_PULL_REQUEST", "true"], ["APPLICATION_BASE_URL", "https://other.example.com"],
      ["EMAIL_PROVIDER", "console"], ["RESEND_API_KEY", ""], ["AUTH_SECRET", "short"], ["STAGING_EMAIL_RECIPIENT_ALLOWLIST", "[]"],
    ]) expect(permitsReviewedStagingIntake({ ...environment, [key]: value })).toBe(false);
  });
  it("supports unlisted candidate OTPs only with explicit open mode and current owner approval", async () => {
    const open = { ...environment, STAGING_CANDIDATE_EMAIL_OTP_OPEN_RECIPIENTS: "true", STAGING_EMAIL_RECIPIENT_ALLOWLIST: "[]" };
    expect(permitsReviewedStagingIntake(open)).toBe(true);
    expect(permitsReviewedStagingIntake({ ...open, HR_WORKERS_ENABLED: "true" })).toBe(false);
    expect(permitsReviewedStagingIntake({ ...open, STAGING_CANDIDATE_EMAIL_OTP_OPEN_RECIPIENTS: "false" })).toBe(false);
    for (const [key, value] of Object.entries(open)) vi.stubEnv(key, value);
    const { db, tx } = store();
    db.hrCandidateIntakePolicy.findMany.mockResolvedValueOnce([]);
    await expect(currentIntakePolicy(tx, organizationId, now, vacancyId)).resolves.toBeNull();
    await expect(currentIntakePolicy(tx, organizationId, now, vacancyId)).resolves.toEqual(policy);
    const newEmail = "unlisted@example.com";
    const issued = createEmailIntakeChallenge({ ...input, email: newEmail }, { organizationId, vacancyId, policyId: policy.id }, now);
    await expect(verifyEmailIntakeChallenge(tx, issued.envelope, issued.code, { organizationId, vacancyId }, now)).resolves.toMatch(/^[0-9a-f]{64}$/);
    expect(db.applicant.create).toHaveBeenCalledWith({ data: expect.objectContaining({ email: newEmail, normalizedEmail: newEmail }) });
    db.hrCandidateIdentityClaim.findFirst.mockResolvedValueOnce({ id: "claim", identity: { ...identity, proofReference: stagingEmailProofReference(organizationId, newEmail), applicant: { ...applicant, email: newEmail } } });
    await expect(readVerifiedCandidateIntake(tx, organizationId, token, now, vacancyId)).resolves.toMatchObject({ identity: { applicant: { email: newEmail } } });
  });
  it("requires current owner approval and does not restrict the reviewed policy to one vacancy", async () => {
    const { db, tx } = store();
    await expect(currentIntakePolicy(tx, organizationId, now, vacancyId)).resolves.toEqual(policy);
    await expect(currentIntakePolicy(tx, organizationId, now, anotherVacancy)).resolves.toEqual(policy);
    await expect(currentIntakePolicy(tx, organizationId, now)).resolves.toEqual(policy);
    db.hrCandidateIntakePolicy.findMany.mockResolvedValueOnce([]);
    await expect(currentIntakePolicy(tx, organizationId, now, vacancyId)).resolves.toBeNull();
    db.hrCandidateIntakePolicy.findMany.mockResolvedValueOnce([{ ...policy, ownerRevision: 2 }]);
    await expect(currentIntakePolicy(tx, organizationId, now, vacancyId)).resolves.toBeNull();
    db.hrUser.findFirst.mockResolvedValueOnce(null);
    await expect(currentIntakePolicy(tx, organizationId, now, vacancyId)).resolves.toBeNull();
  });
  it("rejects conflicting or unapproved policies and never enables production", async () => {
    const { db, tx } = store();
    db.hrCandidateIntakePolicy.findMany.mockResolvedValueOnce([policy, policy]);
    await expect(currentIntakePolicy(tx, organizationId, now, vacancyId)).resolves.toBeNull();
    vi.stubEnv("APP_ENV", "production");
    await expect(currentIntakePolicy(tx, organizationId, now, vacancyId)).resolves.toBeNull();
    await expect(approveReviewedStagingIntake(tx, actor)).rejects.toThrow("approved staging service");
    expect(db.hrCandidateIntakePolicy.create).not.toHaveBeenCalled();
  });
  it("accepts only current email-proved allowlisted identity", async () => {
    const { db, tx } = store();
    await expect(readVerifiedCandidateIntake(tx, organizationId, token, now, vacancyId)).resolves.toMatchObject({ identity });
    await expect(readVerifiedCandidateIntake(tx, organizationId, token, now, anotherVacancy)).resolves.toMatchObject({ identity });
    for (const changed of [
      { proofReference: "SYNTHETIC_M2:fake" }, { proofedByUserId: "other" },
      { provedAt: new Date("2026-12-09T08:00:00Z") },
      { applicant: { ...applicant, email: "unapproved@example.com" } },
      { applicant: { ...applicant, organizationId: "different-tenant" } },
    ]) {
      db.hrCandidateIdentityClaim.findFirst.mockResolvedValueOnce({ id: "claim", identity: { ...identity, ...changed } });
      await expect(readVerifiedCandidateIntake(tx, organizationId, token, now, vacancyId)).resolves.toBeNull();
    }
  });
  it("disallows manual access keys under the OTP policy", async () => {
    const { db, tx } = store();
    await expect(redeemCandidateIntakeClaim(tx, token, organizationId, now, vacancyId)).rejects.toThrow("Applications cannot be accepted");
    expect(db.hrCandidateIdentityClaim.findFirst).not.toHaveBeenCalled();
  });
  it("creates a policy only on explicit authorized owner approval and does not replace another policy", async () => {
    const { db, tx } = store();
    db.hrCandidateIntakePolicy.findMany.mockResolvedValueOnce([]);
    await expect(approveReviewedStagingIntake(tx, actor)).resolves.toEqual(policy);
    expect(db.hrCandidateIntakePolicy.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      organizationId, approvedByUserId: "owner", identityMode: STAGING_EMAIL_OTP,
      activeApplicationMode: "ONE_ACTIVE_PER_VACANCY", applicationLimitMode: "COMMITTED_APPLICATIONS",
    }) });
    db.hrCandidateIntakePolicy.create.mockClear();
    db.hrCandidateIntakePolicy.findMany.mockResolvedValueOnce([]);
    db.hrCandidateIntakePolicy.findFirst.mockResolvedValueOnce({ id: "other-policy" });
    await expect(approveReviewedStagingIntake(tx, actor)).rejects.toThrow("reconciliation");
    expect(db.hrCandidateIntakePolicy.create).not.toHaveBeenCalled();
    await expect(approveReviewedStagingIntake(tx, { ...actor, actorUserId: "other" })).rejects.toThrow("configured company owner");
  });
  it("seals the scoped challenge and rejects tampering, incorrect codes and expiry", () => {
    const issued = createEmailIntakeChallenge(input, { organizationId, vacancyId, policyId: policy.id }, now);
    const challenge = readEmailIntakeChallenge(issued.envelope, now);
    expect(challenge).not.toBeNull();
    expect(challenge).toMatchObject({ organizationId, vacancyId, email, policyId: policy.id });
    expect(challenge?.codeDigest).not.toBe(issued.code);
    expect(emailIntakeCodeMatches(challenge!, issued.code)).toBe(true);
    expect(emailIntakeCodeMatches(challenge!, issued.code === "123456" ? "123457" : "123456")).toBe(false);
    const tampered = (issued.envelope[0] === "A" ? "B" : "A") + issued.envelope.slice(1);
    expect(readEmailIntakeChallenge(tampered, now)).toBeNull();
    expect(readEmailIntakeChallenge(issued.envelope, new Date(now.getTime() + 600_000))).toBeNull();
  });
  it("registers only after successful OTP and persists consumed nonce and session digests", async () => {
    const { db, tx } = store();
    const issued = createEmailIntakeChallenge(input, { organizationId, vacancyId, policyId: policy.id }, now);
    const result = await verifyEmailIntakeChallenge(tx, issued.envelope, issued.code, { organizationId, vacancyId }, now);
    expect(result).toMatch(/^[0-9a-f]{64}$/);
    expect(db.applicant.create).toHaveBeenCalledWith({ data: expect.objectContaining({ organizationId, email, normalizedEmail: email }) });
    expect(db.hrCandidateIdentity.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      organizationId, applicantId: applicant.id, policyId: policy.id, proofedByUserId: EMAIL_OTP_PROOF_ACTOR,
    }) });
    expect(requireVacancyIntake).toHaveBeenCalledWith(tx, vacancyId, organizationId);
    expect(db.hrCandidateIdentityClaim.create).toHaveBeenCalledWith({ data: {
      identityId: identity.id, claimDigest: sha256("email-otp:" + issued.nonce), expiresAt: new Date(now.getTime() + 600_000),
      consumedAt: now, sessionDigest: sha256(result), sessionExpiresAt: new Date(now.getTime() + 1_200_000),
    } });
    expect(JSON.stringify(vi.mocked(appendHrAudit).mock.calls)).not.toContain(result);
  });
  it("rejects replay, wrong vacancy, incorrect code and unauthorized mailbox without creating a session", async () => {
    const { db, tx } = store();
    const issued = createEmailIntakeChallenge(input, { organizationId, vacancyId, policyId: policy.id }, now);
    await expect(verifyEmailIntakeChallenge(tx, issued.envelope, issued.code, { organizationId, vacancyId: anotherVacancy }, now)).rejects.toThrow("Applications cannot be accepted");
    await expect(verifyEmailIntakeChallenge(tx, issued.envelope, issued.code === "123456" ? "123457" : "123456", { organizationId, vacancyId }, now)).rejects.toThrow("Applications cannot be accepted");
    db.hrCandidateIdentityClaim.findUnique.mockResolvedValueOnce({ id: "already-consumed" });
    await expect(verifyEmailIntakeChallenge(tx, issued.envelope, issued.code, { organizationId, vacancyId }, now)).rejects.toThrow("Applications cannot be accepted");
    const held = createEmailIntakeChallenge({ ...input, email: "unapproved@example.com" }, { organizationId, vacancyId, policyId: policy.id }, now);
    await expect(verifyEmailIntakeChallenge(tx, held.envelope, held.code, { organizationId, vacancyId }, now)).rejects.toThrow("Applications cannot be accepted");
    expect(db.applicant.create).not.toHaveBeenCalled();
    expect(db.hrCandidateIdentityClaim.create).not.toHaveBeenCalled();
  });
  it("refuses historical candidate identity rather than merging it", async () => {
    const { db, tx } = store();
    const issued = createEmailIntakeChallenge(input, { organizationId, vacancyId, policyId: policy.id }, now);
    db.applicant.findMany.mockResolvedValueOnce([{ ...applicant, candidateIdentity: null }]);
    await expect(verifyEmailIntakeChallenge(tx, issued.envelope, issued.code, { organizationId, vacancyId }, now)).rejects.toThrow("Applications cannot be accepted");
    expect(db.applicant.create).not.toHaveBeenCalled();
    expect(db.hrCandidateIdentityClaim.create).not.toHaveBeenCalled();
  });
  it("reuses the same current email-proved identity without overwriting applicant data", async () => {
    const { db, tx } = store();
    const issued = createEmailIntakeChallenge(input, { organizationId, vacancyId, policyId: policy.id }, now);
    db.applicant.findMany.mockResolvedValueOnce([{ ...applicant, candidateIdentity: identity }]);
    await verifyEmailIntakeChallenge(tx, issued.envelope, issued.code, { organizationId, vacancyId }, now);
    expect(db.applicant.create).not.toHaveBeenCalled();
    expect(db.hrCandidateIdentity.create).not.toHaveBeenCalled();
    expect(db.hrCandidateIdentityClaim.create).toHaveBeenCalledWith({ data: expect.objectContaining({ identityId: identity.id }) });
  });
  it("does not issue a session when vacancy intake is blocked", async () => {
    const { db, tx } = store();
    const issued = createEmailIntakeChallenge(input, { organizationId, vacancyId, policyId: policy.id }, now);
    vi.mocked(requireVacancyIntake).mockRejectedValueOnce(new Error("Vacancy closed"));
    await expect(verifyEmailIntakeChallenge(tx, issued.envelope, issued.code, { organizationId, vacancyId }, now)).rejects.toThrow("Vacancy closed");
    expect(db.hrCandidateIdentityClaim.create).not.toHaveBeenCalled();
  });
});
