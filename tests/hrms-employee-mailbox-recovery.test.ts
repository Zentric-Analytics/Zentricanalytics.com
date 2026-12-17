import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ transaction: vi.fn(), employee: vi.fn(), owner: vi.fn(), update: vi.fn(), proof: vi.fn(), audit: vi.fn(), lifecycle: vi.fn(), final: vi.fn(), enqueue: vi.fn(), process: vi.fn(), existing: vi.fn(), setupNotice: vi.fn(), handoffCreate: vi.fn(), handoffRevoke: vi.fn(), handoffFind: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: m.transaction } }));
vi.mock("@/lib/hr/audit", () => ({ appendHrAudit: m.audit }));
vi.mock("@/lib/hr/auth/invitations", () => ({ createHrInvitation: vi.fn() }));
vi.mock("@/lib/hr/recruitment/employee-lifecycle-authority", () => ({ hasEmployeeLifecycleAuthority: m.lifecycle }));
vi.mock("@/lib/hr/recruitment/final-hiring", () => ({ requireFinalizedRecruitmentConversionAuthority: m.final }));
vi.mock("@/lib/hr/notifications/outbox", () => ({ enqueueHrEmail: m.enqueue }));
vi.mock("@/lib/hr/notifications/worker", () => ({ processHrOutboxItem: m.process }));
import { confirmCompanyMailboxAccess, createCompanyMailboxSetup } from "../src/lib/hr/recruitment/employee-access";
import { employeePersonalEmailDigest } from "../src/lib/hr/recruitment/employee-personal-email-verification";

const input = { organizationId: "org", actorUserId: "hr", employeeId: "employee", companyEmail: "newhire@zentricanalytics.com", setupMode: "provider" as const,
  loginUrl: "https://mail.zentricanalytics.com", secureSetupLink: "https://mail.zentricanalytics.com/setup/one-time", instructions: "Use the supplied secure link to finish setup." };
const applicant = { id: "person", organizationId: "org", email: "person@example.com", candidateIdentity: null };
const employee = { id: "employee", userId: null, employmentStatus: "PRE_HIRE", companyEmail: null, mailboxSetupRevision: 0,
  recruitmentApplication: { id: "app", applicantId: "person", organizationId: "org", status: "Hired", deletedAt: null,
    stages: [{ stageOrder: 8, status: "Approved" }], applicant } };
const record = { id: "verification", organizationId: "org", applicationId: "app", recipientEmailDigest: "", status: "VERIFIED", verifiedAt: new Date() };

describe("employee mailbox setup recovery", () => {
  beforeEach(() => {
    vi.clearAllMocks(); process.env.AUTH_SECRET = "a-secure-test-secret-with-at-least-thirty-two-characters";
    record.recipientEmailDigest = employeePersonalEmailDigest(applicant.email);
    m.existing.mockResolvedValue(null);
    m.setupNotice.mockResolvedValue({ id: "setup-message" });
    const tx = { hrEmployee: { findFirstOrThrow: m.employee, findFirst: m.owner, update: m.update }, hrMailboxCredentialHandoff: { updateMany: m.handoffRevoke, create: m.handoffCreate, findFirst: m.handoffFind }, hrEmailOutbox: { findUnique: m.existing, findFirst: m.setupNotice },
      hrEmployeePersonalEmailVerification: { findFirst: m.proof } };
    m.transaction.mockImplementation(async (fn: (client: typeof tx) => unknown) => fn(tx));
    m.employee.mockResolvedValue(employee); m.owner.mockResolvedValue(null); m.update.mockResolvedValue({ ...employee, companyEmail: input.companyEmail });
    m.handoffCreate.mockResolvedValue({}); m.handoffRevoke.mockResolvedValue({ count: 0 });
    m.handoffFind.mockResolvedValue(null);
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
  it("stores a temporary mailbox credential only in an encrypted single-use handoff and does not place it in email text", async () => {
    const credential = "Synthetic-Temporary-Credential-4831";
    await createCompanyMailboxSetup({ ...input, setupMode: "temporary", secureSetupLink: undefined, temporaryCredential: credential, providerRequiresChange: true });
    const payload = m.enqueue.mock.calls[0][1].payload;
    expect(payload).not.toHaveProperty("bootstrapEnvelope");
    expect(payload.handoffEnvelope).toBeTruthy();
    expect(JSON.stringify(payload)).not.toContain(credential);
    expect(m.handoffCreate).toHaveBeenCalledOnce();
    expect(m.handoffCreate.mock.calls[0][0].data.credentialEnvelope).not.toBe(credential);
    expect(m.handoffCreate.mock.calls[0][0].data.tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(m.handoffCreate.mock.calls[0][0].data.expiresAt).toBeInstanceOf(Date);
    expect(m.enqueue.mock.calls[0][1].messageExpiresAt).toBeInstanceOf(Date);
    expect(m.enqueue.mock.calls[0][1].payload.handoffExpiresAt).toBe(m.enqueue.mock.calls[0][1].messageExpiresAt.toISOString());
    expect(m.audit.mock.calls[0][1].newValues).not.toHaveProperty("temporaryCredential");
  });
  it("requires the provider to force a first-login credential change", async () => {
    await expect(createCompanyMailboxSetup({ ...input, setupMode: "temporary", secureSetupLink: undefined, temporaryCredential: "Synthetic-Temporary-Credential-4831", providerRequiresChange: false }))
      .rejects.toThrow("forces a change");
    expect(m.update).not.toHaveBeenCalled();
  });
  it("reuses an exact existing request instead of sending a duplicate setup notice", async () => {
    m.employee.mockResolvedValue({ ...employee, mailboxSetupRevision: 1 });
    m.existing.mockResolvedValue({ id: "already-queued", status: "PROVIDER_ACCEPTED" });
    await createCompanyMailboxSetup(input);
    expect(m.enqueue).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
    expect(m.process).toHaveBeenCalledWith("already-queued", expect.any(Date), "org");
  });
  it("creates a new provider setup revision after a terminal bounce instead of reusing the undeliverable notice", async () => {
    m.employee.mockResolvedValue({ ...employee, mailboxSetupRevision: 1 });
    m.existing.mockResolvedValue({ id: "bounced-notice", status: "BOUNCED" });
    await createCompanyMailboxSetup(input);
    expect(m.update).toHaveBeenCalledWith({ where: { id: "employee" }, data: expect.objectContaining({ mailboxSetupRevision: 2, companyEmailStatus: "PENDING" }) });
    expect(m.enqueue).toHaveBeenCalledOnce();
    expect(m.enqueue.mock.calls[0][1].idempotencyKey).toMatch(/:2:[a-f0-9]{64}$/);
  });
  it("reissues a temporary handoff after the prior notice was abandoned", async () => {
    const credential = "Synthetic-Temporary-Credential-4831";
    m.employee.mockResolvedValue({ ...employee, mailboxSetupRevision: 1 });
    m.existing.mockResolvedValue({ id: "abandoned-notice", status: "ABANDONED" });
    m.handoffFind.mockResolvedValue({ id: "old-handoff" });
    await createCompanyMailboxSetup({ ...input, setupMode: "temporary", secureSetupLink: undefined, temporaryCredential: credential, providerRequiresChange: true });
    expect(m.update).toHaveBeenCalledWith({ where: { id: "employee" }, data: expect.objectContaining({ mailboxSetupRevision: 2 }) });
    expect(m.handoffCreate).toHaveBeenCalledOnce();
    expect(m.enqueue).toHaveBeenCalledOnce();
  });
  it("requires mailbox delivery evidence for the exact employee and setup revision", async () => {
    const confirmedEmployee = { id: "employee", organizationId: "org", companyEmail: "newhire@zentricanalytics.com", mailboxLoginUrl: "https://mail.zentricanalytics.com",
      mailboxSetupRevision: 7, recruitmentApplication: { id: "app", status: "Hired", stages: [{ stageOrder: 8, status: "Approved" }] } };
    m.employee.mockResolvedValue(confirmedEmployee);
    await confirmCompanyMailboxAccess({ organizationId: "org", actorUserId: "hr", employeeId: "employee", confirmed: true });
    expect(m.setupNotice).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ AND: [
      { payload: { path: ["employeeId"], equals: "employee" } },
      { OR: [
        { payload: { path: ["setupRevision"], equals: 7 } },
        { idempotencyKey: "hr-mailbox-welcome:employee:7" },
      ] },
    ] }) }));
  });

  it("keeps confirmation compatible with accepted pre-release setup notices for the same employee and revision", async () => {
    const confirmedEmployee = { id: "employee", organizationId: "org", companyEmail: "newhire@zentricanalytics.com", mailboxLoginUrl: "https://mail.zentricanalytics.com",
      mailboxSetupRevision: 3, recruitmentApplication: { id: "app", status: "Hired", stages: [{ stageOrder: 8, status: "Approved" }] } };
    m.employee.mockResolvedValue(confirmedEmployee);
    await confirmCompanyMailboxAccess({ organizationId: "org", actorUserId: "hr", employeeId: "employee", confirmed: true });
    const query = m.setupNotice.mock.calls[0][0].where;
    expect(query.AND[1].OR).toContainEqual({ idempotencyKey: "hr-mailbox-welcome:employee:3" });
    expect(query.AND[0]).toEqual({ payload: { path: ["employeeId"], equals: "employee" } });
  });
});
