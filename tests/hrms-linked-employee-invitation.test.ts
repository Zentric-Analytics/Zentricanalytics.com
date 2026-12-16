import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  transaction: vi.fn(), employee: vi.fn(), existing: vi.fn(), create: vi.fn(), update: vi.fn(),
  role: vi.fn(), assign: vi.fn(), audit: vi.fn(), invite: vi.fn(), primaryAuthority: vi.fn(), finalAuthority: vi.fn(),
}));
vi.mock("../src/lib/hr/recruitment/employee-lifecycle-authority", () => ({ hasEmployeeLifecycleAuthority: m.primaryAuthority }));
vi.mock("../src/lib/hr/recruitment/final-hiring", () => ({ requireFinalizedRecruitmentConversionAuthority: m.finalAuthority }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: m.transaction } }));
vi.mock("@/lib/hr/audit", () => ({ appendHrAudit: m.audit }));
vi.mock("@/lib/hr/auth/invitations", () => ({ createHrInvitation: m.invite }));
import { createLinkedEmployeeInvitation } from "../src/lib/hr/recruitment/employee-access";
const input = { organizationId: "org", actorUserId: "hr", employeeId: "employee" };
const application = { id: "app", organizationId: "org", vacancyId: "vacancy", deletedAt: null, status: "Hired", stages: [{ stageOrder: 8, status: "Approved" }] };
const employee = { id: "employee", userId: null, employmentStatus: "DRAFT", companyEmail: "company@zentricanalytics.com", mailboxVerifiedAt: new Date("2030-01-01"), mailboxVerifiedEmail: "company@zentricanalytics.com", recruitmentApplication: application };
describe("linked employee invitations", () => {
  it.each(["TERMINATED", "SUSPENDED", "ARCHIVED", "RESIGNED"])("blocks account setup for %s employment", async (employmentStatus) => {
    m.employee.mockResolvedValue({ ...employee, employmentStatus });
    await expect(createLinkedEmployeeInvitation(input)).rejects.toThrow("employment status");
    expect(m.invite).not.toHaveBeenCalled();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    m.transaction.mockReset().mockImplementation(async fn => fn({ hrUser: { findUnique: m.existing, create: m.create }, hrEmployee: { findFirstOrThrow: m.employee, update: m.update }, hrRole: { findUniqueOrThrow: m.role }, hrUserRole: { upsert: m.assign } }));
    m.employee.mockResolvedValue(employee);
    m.existing.mockResolvedValue(null);
    m.create.mockResolvedValue({ id: "new-user" });
    m.role.mockResolvedValue({ id: "employee-role" });
    m.invite.mockResolvedValue({ invitation: { id: "invite" }, rawToken: "not-returned" });
    m.primaryAuthority.mockReset().mockResolvedValue(true);
    m.finalAuthority.mockReset().mockResolvedValue({ id: "recorded-conversion" });
  });
  it("retries an aborted provisioning transaction and reuses the winning account", async () => {
    m.transaction.mockRejectedValueOnce({ code: "P2034" });
    m.employee.mockResolvedValue({ ...employee, userId: "same-user" });
    m.existing.mockResolvedValue({ id: "same-user", employee: { id: "employee" }, status: "INVITED", passwordHash: null });
    expect(await createLinkedEmployeeInvitation(input)).toEqual({ userId: "same-user", invitationId: "invite" });
    expect(m.transaction).toHaveBeenCalledTimes(2);
    expect(m.create).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
    expect(m.invite).toHaveBeenCalledOnce();
  });
  it("bounds transaction conflict retries and never sends on exhaustion", async () => {
    m.transaction.mockRejectedValue({ code: "P2034" });
    await expect(createLinkedEmployeeInvitation(input)).rejects.toThrow("Reload");
    expect(m.transaction).toHaveBeenCalledTimes(3);
    expect(m.invite).not.toHaveBeenCalled();
  });
  it("rechecks authority on retry instead of carrying the previous permission forward", async () => {
    m.transaction.mockRejectedValueOnce({ code: "P2034" });
    m.primaryAuthority.mockResolvedValue(false);
    await expect(createLinkedEmployeeInvitation(input)).rejects.toThrow("primary administrator");
    expect(m.transaction).toHaveBeenCalledTimes(2);
    expect(m.create).not.toHaveBeenCalled();
    expect(m.invite).not.toHaveBeenCalled();
  });
  it("does not retry an authority or unexpected provisioning failure", async () => {
    m.transaction.mockRejectedValue(new Error("Authority denied"));
    await expect(createLinkedEmployeeInvitation(input)).rejects.toThrow("Authority denied");
    expect(m.transaction).toHaveBeenCalledOnce();
    expect(m.invite).not.toHaveBeenCalled();
  });
  it("does not replay provisioning when the separate invitation step fails", async () => {
    m.invite.mockRejectedValueOnce({ code: "P2034" });
    await expect(createLinkedEmployeeInvitation(input)).rejects.toEqual({ code: "P2034" });
    expect(m.transaction).toHaveBeenCalledOnce();
    expect(m.invite).toHaveBeenCalledOnce();
  });
  it("links the completed applicant and invites company email without activating employment", async () => {
    expect(await createLinkedEmployeeInvitation(input)).toEqual({ userId: "new-user", invitationId: "invite" });
    expect(m.update).toHaveBeenCalledWith({ where: { id: "employee" }, data: { userId: "new-user" } });
    expect(m.invite).toHaveBeenCalledWith({ organizationId: "org", userId: "new-user", createdById: "hr", recipient: "company@zentricanalytics.com" }, expect.any(Function));
    expect(m.primaryAuthority).toHaveBeenCalledWith(expect.anything(), { ...input, permission: "user.invite" });
    expect(m.finalAuthority).toHaveBeenCalledWith(expect.anything(), { ...input, applicationId: application.id });
    expect(m.primaryAuthority.mock.invocationCallOrder[0]).toBeLessThan(m.create.mock.invocationCallOrder[0]);
  });
  it("rejects an unreconciled conversion even for a primary administrator", async () => {
    m.finalAuthority.mockRejectedValueOnce(new Error("Reviewed vacancy required for final hiring"));
    await expect(createLinkedEmployeeInvitation(input)).rejects.toThrow("Reviewed vacancy required");
    expect(m.create).not.toHaveBeenCalled();
    expect(m.invite).not.toHaveBeenCalled();
  });
  it("rechecks lost HR authority in the separate invitation transaction", async () => {
    m.invite.mockImplementationOnce(async (_input, authorize) => {
      m.primaryAuthority.mockResolvedValue(false);
      m.employee.mockResolvedValue({ ...employee, userId: "new-user" });
      await authorize({ hrEmployee: { findFirstOrThrow: m.employee } });
      throw new Error("Unexpected authorization");
    });
    await expect(createLinkedEmployeeInvitation(input)).rejects.toThrow("primary administrator");
    expect(m.primaryAuthority).toHaveBeenCalledTimes(2);
  });
  it.each([null, { ...application, organizationId: "other" }, { ...application, status: "Review" }, { ...application, stages: [] }])("refuses incomplete or cross-org lineage", async (recruitmentApplication) => {
    m.employee.mockResolvedValue({ ...employee, recruitmentApplication });
    await expect(createLinkedEmployeeInvitation(input)).rejects.toThrow("final HR approval");
    expect(m.invite).not.toHaveBeenCalled();
  });
  it("blocks a reviewer whose locked primary authority is absent", async () => {
    m.primaryAuthority.mockResolvedValue(false);
    await expect(createLinkedEmployeeInvitation(input)).rejects.toThrow("primary administrator");
    expect(m.create).not.toHaveBeenCalled();
    expect(m.assign).not.toHaveBeenCalled();
    expect(m.invite).not.toHaveBeenCalled();
  });
  it("refuses absent company email", async () => {
    m.employee.mockResolvedValue({ ...employee, companyEmail: null });
    await expect(createLinkedEmployeeInvitation(input)).rejects.toThrow("valid company email");
    expect(m.invite).not.toHaveBeenCalled();
  });
  it("refuses a malformed company address", async () => {
    m.employee.mockResolvedValue({ ...employee, companyEmail: "invalid" });
    await expect(createLinkedEmployeeInvitation(input)).rejects.toThrow("valid company email");
    expect(m.create).not.toHaveBeenCalled();
    expect(m.invite).not.toHaveBeenCalled();
  });
  it("refuses issuance if the linked employee changes after provisioning", async () => {
    m.invite.mockImplementationOnce(async (_input, authorize) => {
      m.employee.mockResolvedValue({ ...employee, userId: "different-user" });
      return authorize({ hrEmployee: { findFirstOrThrow: m.employee } });
    });
    await expect(createLinkedEmployeeInvitation(input)).rejects.toThrow("linkage changed");
  });
  it("never adopts an unrelated email-only account", async () => {
    m.existing.mockResolvedValue({ id: "other-user", employee: null });
    await expect(createLinkedEmployeeInvitation(input)).rejects.toThrow("another account");
    expect(m.update).not.toHaveBeenCalled();
  });
  it("reuses existing linked invited account", async () => {
    m.employee.mockResolvedValue({ ...employee, userId: "same-user" });
    m.existing.mockResolvedValue({ id: "same-user", employee: { id: "employee" }, status: "INVITED", passwordHash: null });
    await createLinkedEmployeeInvitation(input);
    expect(m.create).not.toHaveBeenCalled();
  });
  it("does not record a second account-link event when retrying an already linked invitation", async () => {
    m.employee.mockResolvedValue({ ...employee, userId: "same-user" });
    m.existing.mockResolvedValue({ id: "same-user", employee: { id: "employee" }, status: "INVITED", passwordHash: null });
    await createLinkedEmployeeInvitation(input);
    await createLinkedEmployeeInvitation(input);
    expect(m.audit).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
  });
  it("does not reset an active account", async () => {
    m.existing.mockResolvedValue({ id: "same-user", employee: { id: "employee" }, status: "ACTIVE", passwordHash: "hash" });
    await expect(createLinkedEmployeeInvitation(input)).rejects.toThrow("already set up");
  });
});
