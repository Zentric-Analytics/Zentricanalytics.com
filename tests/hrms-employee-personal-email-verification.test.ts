import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { sha256 } from "../src/lib/security";

const mocks = vi.hoisted(() => ({ transaction: vi.fn(), audit: vi.fn(), emailPolicy: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: mocks.transaction } }));
vi.mock("@/lib/hr/audit/index", () => ({ appendHrAudit: mocks.audit }));
vi.mock("@/lib/email-runtime-policy.mjs", () => ({ evaluateCandidateEmailOtpPolicy: mocks.emailPolicy }));
import { employeePersonalEmailDigest, isExistingPersonalEmailProof, verifyEmployeePersonalEmail } from "../src/lib/hr/recruitment/employee-personal-email-verification";

const token = "A".repeat(48);
const id = "verification-id";
const code = "123456";
const secret = "a-secure-test-secret-with-at-least-thirty-two-characters";
function storedCode() { return createHmac("sha256", secret).update(`employee-personal-email:${id}:${code}`).digest("hex"); }
function challenge(overrides: Record<string, unknown> = {}) {
  return { id, organizationId: "org", applicationId: "app", tokenHash: sha256(token), codeHash: storedCode(), status: "ACTIVE",
    dispatchStatus: "sent", attemptCount: 0, expiresAt: new Date("2027-01-01T00:10:00Z"), verifiedAt: null, revokedAt: null,
    recipientEmailDigest: employeePersonalEmailDigest("person@example.com"), application: { status: "Hired", applicant: { email: "person@example.com" }, hrEmployee: { id: "employee" }, stages: [{ status: "Approved" }] }, ...overrides };
}
function setup(record = challenge()) {
  const tx = {
    $queryRaw: vi.fn(),
    hrEmployeePersonalEmailVerification: {
      findUnique: vi.fn().mockResolvedValueOnce({ id }).mockResolvedValueOnce(record),
      update: vi.fn().mockResolvedValue({}), updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
  mocks.transaction.mockImplementation((fn: (arg: typeof tx) => unknown) => fn(tx));
  return tx;
}

describe("employee personal email verification recovery", () => {
  beforeEach(() => { vi.clearAllMocks(); process.env.AUTH_SECRET = secret; mocks.emailPolicy.mockReturnValue({ decision: "ALLOW" }); });
  it("accepts only prior OTP proof for this organization's exact current mailbox", () => {
    const email = "person@example.com";
    const proof = { organizationId: "org", policyId: "policy", policy: { id: "policy", identityMode: "STAGING_EMAIL_OTP", approvedAt: new Date("2025-01-01T00:00:00Z"), effectiveFrom: new Date("2025-01-01T00:00:00Z") }, proofReference: `STAGING_EMAIL_OTP:${sha256(JSON.stringify(["org", email]))}`,
      proofedByUserId: "SYSTEM_EMAIL_OTP", provedAt: new Date("2026-01-01T00:00:00Z"), revokedAt: null };
    expect(isExistingPersonalEmailProof(proof, { organizationId: "org", email }, "org")).toBe(true);
    expect(isExistingPersonalEmailProof({ ...proof, proofedByUserId: "STAGING_FIXTURE_PRIOR_PROOF" }, { organizationId: "org", email }, "org")).toBe(false);
    expect(isExistingPersonalEmailProof(proof, { organizationId: "org", email: "different@example.com" }, "org")).toBe(false);
    expect(isExistingPersonalEmailProof({ ...proof, revokedAt: new Date() }, { organizationId: "org", email }, "org")).toBe(false);
  });
  it("records one successful code as mailbox proof and audits it", async () => {
    const tx = setup();
    const result = await verifyEmployeePersonalEmail(token, code, new Date("2027-01-01T00:05:00Z"));
    expect(result.applicationId).toBe("app");
    expect(tx.hrEmployeePersonalEmailVerification.updateMany).toHaveBeenCalledWith({ where: expect.objectContaining({ id, status: "ACTIVE", attemptCount: 0 }),
      data: { status: "VERIFIED", verifiedAt: new Date("2027-01-01T00:05:00Z") } });
    expect(mocks.audit).toHaveBeenCalledWith(tx, expect.objectContaining({ action: "hr.employee.personal_email_verified", entityId: "app" }));
  });
  it("persists failed attempts and rejects an incorrect code", async () => {
    const tx = setup();
    await expect(verifyEmployeePersonalEmail(token, "000000", new Date("2027-01-01T00:05:00Z"))).rejects.toThrow("That code is not correct");
    expect(tx.hrEmployeePersonalEmailVerification.update).toHaveBeenCalledWith({ where: { id }, data: { attemptCount: 1 } });
  });
  it("revokes the challenge when the contact email changes before redemption", async () => {
    const tx = setup(challenge({ application: { status: "Hired", applicant: { email: "new@example.com" }, hrEmployee: { id: "employee" }, stages: [{ status: "Approved" }] } }));
    await expect(verifyEmployeePersonalEmail(token, code, new Date("2027-01-01T00:05:00Z"))).rejects.toThrow("contact or hiring status changed");
    expect(tx.hrEmployeePersonalEmailVerification.update).toHaveBeenCalledWith({ where: { id }, data: { status: "REVOKED", revokedAt: expect.any(Date) } });
  });
});
