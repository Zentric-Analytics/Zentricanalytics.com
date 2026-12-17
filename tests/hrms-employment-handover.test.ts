import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
const m = vi.hoisted(() => ({ access: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/hr/recruitment/stage-access", () => ({ assertRecruitmentStageAccess: m.access }));
vi.mock("@/lib/hr/audit", () => ({ appendHrAudit: m.audit }));
import { reconcileRecruitmentEmployment } from "../src/lib/hr/recruitment/employment-handover";

const input = { organizationId: "org", applicationId: "app", actorUserId: "hr" };
const startDate = new Date("2027-01-05T00:00:00Z");
function fixture() {
  const terms = { id: "terms", employerName: "Synthetic employer", workplaceCountry: "NG", startKind: "DATE_TIME", startLocalDate: "2027-01-05", startLocalTime: "00:00", startTimezone: "UTC", employmentType: "FULL_TIME", workMode: "REMOTE", startDate, location: "Remote" };
  const employee = { id: "employee", userId: "existing-login", employmentStatus: "DRAFT", hireDate: null, startDate: null, workMode: null };
  const offer = { id: "offer", acceptedVersion: terms, approvals: [{ offerVersionId: "terms", decision: "APPROVED" }] };
  const acceptance = { offerId: offer.id, offerVersionId: terms.id, applicantId: "person" };
  const tx = {
    jobApplication: { findFirstOrThrow: vi.fn().mockResolvedValue({ id: "app", applicantId: "person" }) },
    hrEmployee: { findFirstOrThrow: vi.fn().mockResolvedValue(employee), update: vi.fn().mockResolvedValue(employee) },
    hrRecruitmentOffer: { findFirstOrThrow: vi.fn().mockResolvedValue(offer) },
    hrRecruitmentOfferAcceptance: { findUnique: vi.fn().mockResolvedValue(acceptance) },
    hrRecruitmentActivationAttempt: { findFirst: vi.fn().mockResolvedValue(null) },
    hrRecruitmentActivation: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
  };
  return { tx, employee, offer, acceptance, run: () => reconcileRecruitmentEmployment(tx as unknown as Prisma.TransactionClient, input) };
}
describe("accepted employment reconciliation", () => {
  beforeEach(() => vi.clearAllMocks());
  it("fills accepted terms without changing identity, login or employment status", async () => {
    const f = fixture(); await f.run();
    expect(f.tx.hrEmployee.update).toHaveBeenCalledWith({ where: { id: "employee" }, data: { hireDate: startDate, startDate, workMode: "REMOTE" } });
    expect(m.audit).toHaveBeenCalledOnce();
    expect(m.audit.mock.calls[0][1]).not.toHaveProperty("applicationId");
    expect(m.audit.mock.calls[0][1].newValues).toEqual({ applicationId: "app", offerVersionId: "terms" });
  });
  it("scopes reads and requires completed final approval", async () => {
    const f = fixture(); await f.run();
    expect(m.access).toHaveBeenCalledWith(f.tx, { ...input, stage: 8 });
    expect(f.tx.jobApplication.findFirstOrThrow).toHaveBeenCalledWith({ where: expect.objectContaining({ organizationId: "org", status: "Hired", deletedAt: null, stages: { some: { stageOrder: 8, status: "Approved" } } }) });
    expect(f.tx.hrRecruitmentOfferAcceptance.findUnique).toHaveBeenCalledWith({ where: { offerVersionId: "terms" } });
  });
  it("refuses unauthorized repair before reading records", async () => {
    const f = fixture(); m.access.mockRejectedValueOnce(new Error("Not assigned HR"));
    await expect(f.run()).rejects.toThrow("Not assigned HR");
    expect(f.tx.hrEmployee.update).not.toHaveBeenCalled();
  });
  it("refuses a different accepted version", async () => {
    const f = fixture(); f.acceptance.offerVersionId = "other";
    await expect(f.run()).rejects.toThrow("approved, accepted");
  });
  it("refuses unapproved terms", async () => {
    const f = fixture(); f.offer.approvals = [];
    await expect(f.run()).rejects.toThrow("approved, accepted");
  });
  it("does not overwrite conflicting dates", async () => {
    const f = fixture(); f.tx.hrEmployee.findFirstOrThrow.mockResolvedValue({ ...f.employee, hireDate: new Date("2026-01-01") });
    await expect(f.run()).rejects.toThrow("conflict");
    expect(f.tx.hrEmployee.update).not.toHaveBeenCalled();
  });
  it("does not modify an active employee with incomplete details", async () => {
    const f = fixture(); f.employee.employmentStatus = "ACTIVE";
    await expect(f.run()).rejects.toThrow("unactivated");
  });
  it("is a no-op when exact terms are already recorded", async () => {
    const f = fixture();
    f.tx.hrEmployee.findFirstOrThrow.mockResolvedValue({ ...f.employee, hireDate: startDate, startDate, workMode: "REMOTE" });
    await f.run();
    expect(f.tx.hrEmployee.update).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });
  it("releases only the governed-start review hold after valid reconciliation", async () => {
    const f = fixture();
    f.tx.hrRecruitmentActivationAttempt.findFirst.mockResolvedValue({ reasonCode: "GOVERNED_START_RECONCILIATION_REQUIRED" });
    f.tx.hrRecruitmentActivation.updateMany.mockResolvedValue({ count: 1 });
    const outcome = await f.run();
    expect(outcome.status).toBe("RECONCILED");
    expect(f.tx.hrRecruitmentActivation.updateMany).toHaveBeenCalledWith({ where: {
      organizationId: "org", employeeId: "employee", employeeActivatedAt: null, disposition: "REVIEW_REQUIRED",
    }, data: { disposition: null, nextAttemptAt: expect.any(Date), automaticRetries: 0 } });
    expect(m.audit).toHaveBeenCalledTimes(2);
    expect(m.audit.mock.calls[1][1].action).toBe("hr.recruitment.activation_review_released");
  });
  it("preserves review holds for unrelated activation reasons", async () => {
    const f = fixture();
    f.tx.hrRecruitmentActivationAttempt.findFirst.mockResolvedValue({ reasonCode: "FINAL_HIRING_RECONCILIATION_REQUIRED" });
    await f.run();
    expect(f.tx.hrRecruitmentActivation.updateMany).not.toHaveBeenCalled();
  });
});
