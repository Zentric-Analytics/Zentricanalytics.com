import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
const m = vi.hoisted(() => ({ access: vi.fn(), evidence: vi.fn(), checklist: vi.fn(), employment: vi.fn(), profile: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/hr/recruitment/personal-handover", () => ({ transferApprovedOnboardingProfile: m.profile }));
vi.mock("@/lib/hr/recruitment/stage-access", () => ({ assertRecruitmentStageAccess: m.access }));
vi.mock("@/lib/hr/recruitment/verification-evidence", () => ({ requireCurrentHandoverVerification: m.evidence }));
vi.mock("@/lib/hr/recruitment/final-hiring", () => ({ assertFinalChecklist: m.checklist, FinalHiringBlocked: class extends Error {} }));
vi.mock("@/lib/hr/recruitment/employment-handover", () => ({ reconcileRecruitmentEmployment: m.employment }));
vi.mock("@/lib/hr/audit", () => ({ appendHrAudit: m.audit }));
import { completeReviewedRecruitment } from "../src/lib/hr/recruitment/reviewed-completion";
function fixture() {
  const date = new Date("2026-01-01");
  const employee = { id: "employee", userId: "same-user", employmentStatus: "DRAFT", startDate: date };
  const decision = { evidenceDigest: "digest", offerVersionId: "offer-version", offerAcceptanceId: "accepted" };
  const app = { id: "app", applicantId: "person", createdAt: date, stages: Array.from({ length: 8 }, (_, i) => ({ id: `stage${i+1}`, stageOrder: i+1, status: "Approved", title: `Stage ${i+1}`, approvedAt: date })) };
  const tx = { hrEmployee: { findFirstOrThrow: vi.fn().mockResolvedValue(employee), findUniqueOrThrow: vi.fn().mockResolvedValue(employee), update: vi.fn() },
    hrPreHireConversion: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: "conversion" }) },
    hrRecruitmentHandover: { findFirstOrThrow: vi.fn().mockResolvedValue({ id: "handover", offerAcceptanceId: "accepted" }), update: vi.fn() },
    hrFinalHiringDecision: { findFirst: vi.fn()
      .mockResolvedValueOnce({ ...decision, id: "company-decision", actorUserId: "owner" })
      .mockResolvedValueOnce({ ...decision, id: "final-hr-decision", actorUserId: "hr", checklistSubmissionId: "checklist" }) },
    jobApplication: { findFirstOrThrow: vi.fn().mockResolvedValue(app), update: vi.fn() },
    hrLifecycleInstance: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: "lifecycle" }) },
    hrLifecycleTemplate: { upsert: vi.fn().mockResolvedValue({ id: "template" }) },
    hrCandidateEmployeeLink: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn() },
    hrEmployeeStatusHistory: { create: vi.fn() },
  };
  return { tx, app, run: (decisions: { companyApprovalId: string; finalHrApprovalId: string } | null = {
    companyApprovalId: "company-decision", finalHrApprovalId: "final-hr-decision",
  }) => completeReviewedRecruitment(tx as unknown as Prisma.TransactionClient,
    { organizationId: "org", applicationId: "app", actorUserId: "hr" }, undefined, decisions ?? undefined) };
}
describe("reviewed recruitment completion", () => {
  beforeEach(() => vi.clearAllMocks());
  it("records eight completed source stages on the same employee, without activating them", async () => {
    const f = fixture(); await f.run(); const data = f.tx.hrLifecycleInstance.create.mock.calls[0][0].data;
    expect(data.employeeId).toBe("employee"); expect(data.status).toBe("COMPLETED");
    expect(data.tasks.create).toHaveLength(8); expect(data.tasks.create.every((t: {status: string}) => t.status === "COMPLETED")).toBe(true);
    // Mirrors HrLifecycleTask_terminal_state_check: completed rows require
    // a timestamp, actor and notes. Mock-only tests previously missed the actor.
    for (const task of data.tasks.create) {
      expect(task.completedAt).toBeInstanceOf(Date);
      expect(task.completedById).toBe('hr');
      expect(task.completionNotes.trim().length).toBeGreaterThanOrEqual(3);
      expect(task.evidenceReference).toMatch(/^recruitment-stage:/);
    }
    expect(f.tx.hrEmployee.update).toHaveBeenCalledWith({ where: { id: "employee" }, data: { employmentStatus: "PRE_HIRE" } });
    expect(f.tx.hrPreHireConversion.create.mock.calls[0][0].data.employeeId).toBe("employee");
    expect(f.tx.hrPreHireConversion.create.mock.calls[0][0].data).toMatchObject({
      companyApprovalId: "company-decision", finalHrApprovalId: "final-hr-decision",
    });
    expect(m.profile).toHaveBeenCalledWith(f.tx, { organizationId: "org", applicationId: "app", actorUserId: "hr" });
  });
  it("blocks unsupported verification before creating onboarding", async () => {
    const f = fixture(); m.evidence.mockRejectedValueOnce(new Error("Right-to-work approval requires current attributable evidence."));
    await expect(f.run()).rejects.toThrow("Right-to-work"); expect(f.tx.hrLifecycleInstance.create).not.toHaveBeenCalled();
  });
  it("does not duplicate or overwrite existing onboarding", async () => {
    const f = fixture(); f.tx.hrLifecycleInstance.findFirst.mockResolvedValue({ id: "existing" } as never);
    await expect(f.run()).rejects.toThrow("Existing onboarding"); expect(f.tx.hrLifecycleInstance.create).not.toHaveBeenCalled();
  });
  it("is idempotent for an already connected record", async () => {
    const f = fixture(); f.tx.hrPreHireConversion.findUnique.mockResolvedValue({
      id: "existing", organizationId: "org", applicationId: "app", companyApprovalId: "company", finalHrApprovalId: "final",
    } as never);
    expect(await f.run()).toMatchObject({ id: "existing" }); expect(m.evidence).not.toHaveBeenCalled(); expect(f.tx.hrLifecycleInstance.create).not.toHaveBeenCalled();
    expect(m.profile).not.toHaveBeenCalled();
  });
  it("rejects a conversion belonging to a different organization or application before transfer", async () => {
    for (const previous of [
      { id: "existing", organizationId: "other-org", applicationId: "app" },
      { id: "existing", organizationId: "org", applicationId: "other-app" },
    ]) {
      const f = fixture();
      m.profile.mockClear();
      f.tx.hrPreHireConversion.findUnique.mockResolvedValue(previous as never);
      await expect(f.run()).rejects.toThrow("Existing conversion requires authorized reconciliation");
      expect(m.profile).not.toHaveBeenCalled();
      expect(f.tx.hrLifecycleInstance.create).not.toHaveBeenCalled();
    }
  });
  it("prevents alternate entry points from creating a conversion without recorded approvals", async () => {
    const f = fixture();
    await expect(f.run(null)).rejects.toThrow("distinct company and final HR decisions");
    expect(f.tx.hrPreHireConversion.create).not.toHaveBeenCalled();
  });
  it("rejects a company and HR decision made by the same actor", async () => {
    const f = fixture();
    const shared = { actorUserId: "hr", evidenceDigest: "digest", offerVersionId: "offer-version", offerAcceptanceId: "accepted" };
    f.tx.hrFinalHiringDecision.findFirst.mockReset().mockResolvedValueOnce(shared)
      .mockResolvedValueOnce({ ...shared, checklistSubmissionId: "checklist" });
    await expect(f.run()).rejects.toThrow("independent approvals");
    expect(f.tx.hrPreHireConversion.create).not.toHaveBeenCalled();
  });
  it("preserves each source stage approval time and reference without creating another approval", async () => {
    const f = fixture();
    f.app.stages.forEach((stage, index) => { stage.approvedAt = new Date(Date.UTC(2026, 0, index + 1)); });
    await f.run();
    const tasks = f.tx.hrLifecycleInstance.create.mock.calls[0][0].data.tasks.create;
    for (const [index, stage] of f.app.stages.entries()) {
      expect(tasks[index].completedAt).toEqual(stage.approvedAt);
      expect(tasks[index].evidenceReference).toBe(`recruitment-stage:${stage.id}`);
      expect(tasks[index].completionNotes).toContain("not a new stage approval");
    }
  });
  it("blocks incomplete stages", async () => {
    const f = fixture(); f.app.stages[5].status = "Correction Requested";
    await expect(f.run()).rejects.toThrow("All eight");
  });
  it("blocks conflicting candidate links", async () => {
    const f = fixture(); f.tx.hrCandidateEmployeeLink.findUnique.mockResolvedValue({ employeeId: "other" } as never);
    await expect(f.run()).rejects.toThrow("Conflicting candidate");
  });
});
