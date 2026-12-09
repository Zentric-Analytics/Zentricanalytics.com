import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { currentIntakePolicy, permitsReviewedStagingIntake, STAGING_REVIEWED_PRIOR_PROOF } from "../src/lib/hr/recruitment/candidate-intake-policy";
import { readVerifiedCandidateIntake, redeemCandidateIntakeClaim } from "../src/lib/hr/recruitment/candidate-intake-identity";
import { approveReviewedStagingIntake, issueReviewedStagingCandidateKey } from "../src/lib/hr/recruitment/staging-reviewed-intake";
import { sha256 } from "../src/lib/security";
import { appendHrAudit } from "../src/lib/hr/audit";

vi.mock("../src/lib/hr/audit", () => ({ appendHrAudit: vi.fn() }));
vi.mock("../src/lib/hr/recruitment/hr-authority-lock", () => ({ lockHrAccountEligibility: vi.fn() }));
vi.mock("../src/lib/hr/recruitment/public-number", () => ({ nextRecruitmentPublicNumber: vi.fn().mockResolvedValue("APP-2026-000001") }));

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
  HR_STAGING_INTAKE_FIXTURE: "", MISSION2_DISPOSABLE: "",
};
const policy = {
  id: "policy", organizationId, version: 1, approvedByUserId: "owner", ownerRevision: 1,
  identityMode: STAGING_REVIEWED_PRIOR_PROOF, activeApplicationMode: "ONE_ACTIVE_PER_VACANCY",
  applicationLimitMode: "COMMITTED_APPLICATIONS", approvedAt: new Date("2026-12-09T09:00:00Z"),
  effectiveFrom: new Date("2026-12-09T09:00:00Z"), effectiveTo: null, reapplicationMode: null, appealMode: null,
};
const applicant = { id: "applicant", organizationId, email, firstName: "Verified", lastName: "Candidate" };
const identity = { id: "identity", organizationId, applicantId: applicant.id, policyId: policy.id,
  proofReference: "STAGING_REVIEWED:" + "b".repeat(64), proofedByUserId: "owner", provedAt: now, revokedAt: null, applicant };
const token = "a".repeat(64);
const actor = { organizationId, actorUserId: "owner" };
const input = { firstName: applicant.firstName, lastName: applicant.lastName, email, verified: true as const };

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
      findFirst: vi.fn().mockResolvedValue({ id: "claim", expiresAt: new Date("2026-12-10T10:00:00Z"), identity }),
      create: vi.fn().mockResolvedValue({ id: "claim" }), updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
  return { db, tx: db as unknown as Prisma.TransactionClient };
}

beforeEach(() => {
  vi.clearAllMocks();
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
      ["EMAIL_PROVIDER", "console"], ["RESEND_API_KEY", ""], ["STAGING_EMAIL_RECIPIENT_ALLOWLIST", "[]"],
    ]) expect(permitsReviewedStagingIntake({ ...environment, [key]: value })).toBe(false);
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
  it("accepts only current owner-proved allowlisted identity", async () => {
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
  it("requires an unexpired claim and rejects a concurrent repeated redemption", async () => {
    const { db, tx } = store();
    await expect(redeemCandidateIntakeClaim(tx, token, organizationId, now, vacancyId)).resolves.toMatch(/^[0-9a-f]{64}$/);
    expect(db.hrCandidateIdentityClaim.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      claimDigest: sha256(token), consumedAt: null, revokedAt: null, expiresAt: { gt: now },
    }) }));
    db.hrCandidateIdentityClaim.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(redeemCandidateIntakeClaim(tx, token, organizationId, now, vacancyId)).rejects.toThrow("Applications cannot be accepted");
    db.hrCandidateIdentityClaim.findFirst.mockResolvedValueOnce(null);
    await expect(redeemCandidateIntakeClaim(tx, token, organizationId, now, vacancyId)).rejects.toThrow("Applications cannot be accepted");
  });
  it("creates a policy only on explicit authorized owner approval and does not replace another policy", async () => {
    const { db, tx } = store();
    db.hrCandidateIntakePolicy.findMany.mockResolvedValueOnce([]);
    await expect(approveReviewedStagingIntake(tx, actor)).resolves.toEqual(policy);
    expect(db.hrCandidateIntakePolicy.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      organizationId, approvedByUserId: "owner", identityMode: STAGING_REVIEWED_PRIOR_PROOF,
      activeApplicationMode: "ONE_ACTIVE_PER_VACANCY", applicationLimitMode: "COMMITTED_APPLICATIONS",
    }) });
    db.hrCandidateIntakePolicy.create.mockClear();
    db.hrCandidateIntakePolicy.findMany.mockResolvedValueOnce([]);
    db.hrCandidateIntakePolicy.findFirst.mockResolvedValueOnce({ id: "other-policy" });
    await expect(approveReviewedStagingIntake(tx, actor)).rejects.toThrow("reconciliation");
    expect(db.hrCandidateIntakePolicy.create).not.toHaveBeenCalled();
    await expect(approveReviewedStagingIntake(tx, { ...actor, actorUserId: "other" })).rejects.toThrow("configured company owner");
  });
  it("registers only a verified candidate and persists a digest rather than the one-use key", async () => {
    const { db, tx } = store();
    const result = await issueReviewedStagingCandidateKey(tx, actor, input);
    expect(result.key).toMatch(/^[0-9a-f]{64}$/);
    expect(db.applicant.create).toHaveBeenCalledWith({ data: expect.objectContaining({ organizationId, email, normalizedEmail: email }) });
    expect(db.hrCandidateIdentity.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      organizationId, applicantId: applicant.id, policyId: policy.id, proofedByUserId: actor.actorUserId,
    }) });
    expect(db.hrCandidateIdentityClaim.create).toHaveBeenCalledWith({ data: {
      identityId: identity.id, claimDigest: sha256(result.key), expiresAt: new Date("2026-12-10T10:00:00Z"),
    } });
    expect(JSON.stringify(vi.mocked(appendHrAudit).mock.calls)).not.toContain(result.key);
  });
  it("refuses unapproved mailboxes and historical identities rather than merging them", async () => {
    const { db, tx } = store();
    await expect(issueReviewedStagingCandidateKey(tx, actor, { ...input, email: "unapproved@example.com" })).rejects.toThrow("email safety policy");
    db.applicant.findMany.mockResolvedValueOnce([{ ...applicant, candidateIdentity: null }]);
    await expect(issueReviewedStagingCandidateKey(tx, actor, input)).rejects.toThrow("historical record");
    expect(db.applicant.create).not.toHaveBeenCalled();
    expect(db.hrCandidateIdentityClaim.create).not.toHaveBeenCalled();
  });
  it("reissues a key for the same reviewed identity and revokes previous sessions", async () => {
    const { db, tx } = store();
    db.applicant.findMany.mockResolvedValueOnce([{ ...applicant, candidateIdentity: identity }]);
    await issueReviewedStagingCandidateKey(tx, actor, input);
    expect(db.hrCandidateIdentityClaim.updateMany).toHaveBeenCalledWith({
      where: { identityId: identity.id, revokedAt: null }, data: { revokedAt: now },
    });
    expect(db.applicant.create).not.toHaveBeenCalled();
    expect(db.hrCandidateIdentity.create).not.toHaveBeenCalled();
  });
});
