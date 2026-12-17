import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ transaction: vi.fn(), employee: vi.fn(), owner: vi.fn(), update: vi.fn(), proof: vi.fn(), audit: vi.fn(), lifecycle: vi.fn(), final: vi.fn(), enqueue: vi.fn(), process: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: m.transaction } }));
vi.mock("@/lib/hr/audit", () => ({ appendHrAudit: m.audit }));
vi.mock("@/lib/hr/auth/invitations", () => ({ createHrInvitation: vi.fn() }));
vi.mock("@/lib/hr/recruitment/employee-lifecycle-authority", () => ({ hasEmployeeLifecycleAuthority: m.lifecycle }));
vi.mock("@/lib/hr/recruitment/final-hiring", () => ({ requireFinalizedRecruitmentConversionAuthority: m.final }));
vi.mock("@/lib/hr/notifications/outbox", () => ({ enqueueHrEmail: m.enqueue }));
vi.mock("@/lib/hr/notifications/worker", () => ({ processHrOutboxItem: m.process }));
import { createCompanyMailboxSetup } from "../src/lib/hr/recruitment/employee-access";
import { employeePersonalEmailDigest } from "../src/lib/hr/recruitment/employee-personal-email-verification";

const input = { organizationId: "org", actorUserId: "hr", employeeId: "employee", companyEmail: "newhire@zentricanalytics.com",
  loginUrl: "https://mail.zentricanalytics.com", secureSetupLink: "https://mail.zentricanalytics.com/setup/one-time", instructions: "Use the supplied secure link to set a password." };
const applicant = { id: "person", organizationId: "org", email: "person@example.com", candidateIdentity: null };
const employee = { id: "employee", userId: null, employmentStatus: "PRE_HIRE", companyEmail: null, mailboxSetupRevision: 0,
  recruitmentApplication: { id: "app", applicantId: "person", organizationId: "org", status: "Hired", deletedAt: null,
    stages: [{ stageOrder: 8, status: "Approved" }], applicant } };
const record = { id: "verification", organizationId: "org", applicationId: "app", recipientEmailDigest: "", status: "VERIFIED", verifiedAt: new Date() };

describe("employee mailbox setup recovery", () => {
  beforeEach(() => {
    vi.clearAllMocks(); process.env.AUTH_SECRET = "a-secure-test-secret-with-at-least-thirty-two-characters";
    record.recipientEmailDigest = employeePersonalEmailDigest(applicant.email);
    const tx = { hrEmployee: { findFirstOrThrow: m.employee, findFirst: m.owner, update: m.update },
      hrEmployeePersonalEmailVerification: { findFirst: m.proof } };
    m.transaction.mockImplementation(async (fn: (client: typeof tx) => unknown) => fn(tx));
    m.employee.mockResolvedValue(employee); m.owner.mockResolvedValue(null); m.update.mockResolvedValue({ ...employee, companyEmail: input.companyEmail });
    m.proof.mockResolvedValue(record); m.enqueue.mockResolvedValue({ id: "outbox", organizationId: "org" });
    m.lifecycle.mockResolvedValue(true); m.final.mockResolvedValue({ id: "conversion" });
  });
  it("continues onboarding after a valid recovery OTP without altering the original identity", async () => {
    await createCompanyMailboxSetup(input);
    expect(m.proof).toHaveBeenCalledWith({ where: { organizationId: "org", applicationId: "app", recipientEmailDigest: employeePersonalEmailDigest("person@example.com"),
      status: "VERIFIED", verifiedAt: { not: null }, revokedAt: null }, select: { id: true } });
    expect(m.update).toHaveBeenCalledWith({ where: { id: "employee" }, data: expect.objectContaining({ companyEmail: input.companyEmail, companyEmailStatus: "PENDING" }) });
    const queued = m.enqueue.mock.calls[0][1];
    expect(queued.recipient).toBe(applicant.email);
    expect(queued.payload.secureSetupEnvelope).not.toBe(input.secureSetupLink);
    expect(m.audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "hr.employee.mailbox_setup_instructions_queued" }));
  });
  it("blocks mailbox setup if ownership is not verified", async () => {
    m.proof.mockResolvedValue(null);
    await expect(createCompanyMailboxSetup(input)).rejects.toThrow("current verified candidate personal email");
    expect(m.update).not.toHaveBeenCalled();
    expect(m.enqueue).not.toHaveBeenCalled();
  });
  it("keeps the existing provider-password-link host and HTTPS controls", async () => {
    await expect(createCompanyMailboxSetup({ ...input, secureSetupLink: "https://outside.example/setup" })).rejects.toThrow("assigned mailbox login host");
    expect(m.update).not.toHaveBeenCalled();
  });
});
