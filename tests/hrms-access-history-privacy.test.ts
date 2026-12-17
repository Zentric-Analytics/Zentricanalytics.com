import { beforeEach, describe, expect, it, vi } from "vitest";

const { prisma, requireAuthenticatedUser } = vi.hoisted(() => ({
  prisma: {
    jobApplication: { findFirstOrThrow: vi.fn() },
    hrVacancy: { findFirstOrThrow: vi.fn() },
    hrAccountInvitation: { findMany: vi.fn() },
    hrRecruitmentOffer: { findFirst: vi.fn() },
    hrEmailOutbox: { findMany: vi.fn() },
    hrRecruitmentActivation: { findUnique: vi.fn() },
    hrRecruitmentActivationAttempt: { findMany: vi.fn() },
    hrEmployeePersonalEmailVerification: { findFirst: vi.fn() },
  },
  requireAuthenticatedUser: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma }));
vi.mock("@/lib/hr/permissions/authorize", () => ({ requireAuthenticatedUser }));
vi.mock("@/app/hr/recruitment/[id]/access/actions", () => ({
  sendLinkedInvitationAction: vi.fn(), reconcileEmploymentAction: vi.fn(), activateLinkedEmployeeAction: vi.fn(),
  confirmCompanyMailboxAccessAction: vi.fn(), sendCompanyMailboxSetupAction: vi.fn(), requestPersonalEmailVerificationAction: vi.fn(),
}));
vi.mock("@/app/hr/recruitment/[id]/access/ReviewedFlowForm", () => ({ ReviewedFlowForm: () => null }));
import Page from "@/app/hr/recruitment/[id]/access/page";
import { renderToStaticMarkup } from "react-dom/server";

const auth = (roles: string[], primary = false, status = "ACTIVE") => ({
  user: { id: "reviewer", organizationId: "org", email: "reviewer@example.invalid", isPrimaryAdmin: primary, status },
  roles, permissions: new Set<string>(),
});
const render = () => Page({ params: Promise.resolve({ id: "application" }), searchParams: Promise.resolve({}) });
beforeEach(() => {
  vi.resetAllMocks();
  process.env.AUTH_SECRET = "a-secure-test-secret-with-at-least-thirty-two-characters";
  requireAuthenticatedUser.mockResolvedValue(auth(["HR_ADMIN"]));
  prisma.jobApplication.findFirstOrThrow.mockResolvedValue({
    vacancyId: "vacancy", status: "Hired", stages: [{ status: "Approved" }], candidateIdentity: null,
    applicant: { fullName: "Synthetic", email: "candidate@example.invalid" },
    applicationId: "synthetic", hrEmployee: { id: "employee", userId: "linked-user", companyEmail: null }, emails: [],
  });
  prisma.hrVacancy.findFirstOrThrow.mockResolvedValue({ responsibleHrUserId: "reviewer" });
  prisma.hrAccountInvitation.findMany.mockResolvedValue([]);
  prisma.hrRecruitmentOffer.findFirst.mockResolvedValue(null);
  prisma.hrEmailOutbox.findMany.mockResolvedValue([]);
  prisma.hrRecruitmentActivation.findUnique.mockResolvedValue(null);
  prisma.hrRecruitmentActivationAttempt.findMany.mockResolvedValue([]);
  prisma.hrEmployeePersonalEmailVerification.findFirst.mockResolvedValue(null);
});
describe("account setup history privacy", () => {
  it.each([
    ["revoked HR role", ["EMPLOYEE"], false, "ACTIVE"],
    ["primary flag without Admin", ["EMPLOYEE"], true, "ACTIVE"],
    ["suspended reviewer", ["HR_ADMIN"], false, "SUSPENDED"],
  ])("blocks %s before reading private history", async (_label, roles, primary, status) => {
    requireAuthenticatedUser.mockResolvedValue(auth(roles as string[], primary as boolean, status as string));
    await expect(render()).rejects.toThrow();
    expect(prisma.jobApplication.findFirstOrThrow).not.toHaveBeenCalled();
    expect(prisma.hrAccountInvitation.findMany).not.toHaveBeenCalled();
  });
  it("rejects an unrelated HR reviewer before invitation history is queried", async () => {
    prisma.hrVacancy.findFirstOrThrow.mockResolvedValue({ responsibleHrUserId: "other" });
    await expect(render()).rejects.toThrow("Only the assigned HR person");
    expect(prisma.hrAccountInvitation.findMany).not.toHaveBeenCalled();
  });
  it.each([["HR_ADMIN", false], ["ADMIN", true]])("allows eligible %s with scoped metadata only", async (role, primary) => {
    requireAuthenticatedUser.mockResolvedValue(auth([role as string], primary as boolean));
    if (primary) prisma.hrVacancy.findFirstOrThrow.mockResolvedValue({ responsibleHrUserId: "other" });
    await expect(render()).resolves.toBeTruthy();
    expect(prisma.jobApplication.findFirstOrThrow).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "application", organizationId: "org", deletedAt: null } }));
    expect(prisma.hrAccountInvitation.findMany).toHaveBeenCalledWith({
      where: { organizationId: "org", userId: "linked-user" },
      select: { id: true, createdAt: true, expiresAt: true, usedAt: true, archivedAt: true, status: true, createdBy: { select: { email: true } } },
      orderBy: { createdAt: "desc" }, take: 10,
    });
  });
  it("offers an actionable mailbox ownership recovery to authorized assigned HR", async () => {
    requireAuthenticatedUser.mockResolvedValue({ ...auth(["HR_ADMIN"]), permissions: new Set(["user.invite"]) });
    const page = await render();
    const html = renderToStaticMarkup(page);
    expect(html).toContain("Ownership verification required");
    expect(html).toContain("Send personal email verification code");
    expect(html).toContain("without restarting recruitment");
    expect(html).toContain("Personal email ownership");
  });
});
