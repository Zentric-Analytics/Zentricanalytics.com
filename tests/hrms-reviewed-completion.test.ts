import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
const m = vi.hoisted(() => ({ access: vi.fn(), evidence: vi.fn(), checklist: vi.fn(), employment: vi.fn(), profile: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/hr/recruitment/personal-handover", () => ({ transferApprovedOnboardingProfile: m.profile }));
vi.mock("@/lib/hr/recruitment/stage-access", () => ({ assertRecruitmentStageAccess: m.access }));
vi.mock("@/lib/hr/recruitment/verification-evidence", () => ({ requireCurrentHandoverVerification: m.evidence }));
vi.mock("@/lib/hr/recruitment/final-hiring", () => ({ assertFinalChecklist: m.checklist, requirePrimaryFinalHiringAuthority: vi.fn(), FinalHiringBlocked: class extends Error {} }));
vi.mock("@/lib/hr/recruitment/employment-handover", () => ({ reconcileRecruitmentEmployment: m.employment }));
vi.mock("@/lib/hr/audit", () => ({ appendHrAudit: m.audit }));
import { completeReviewedRecruitment } from "../src/lib/hr/recruitment/reviewed-completion";
function fixture() {
  const date = new Date("2026-01-01");
  const employee = { id: "employee", userId: "same-user", employmentStatus: "DRAFT", startDate: date };
  const decision = { evidenceDigest: "digest", offerVersionId: "offer-version", offerAcceptanceId: "accepted" };
  const app = { id: "app", vacancyId: "vacancy", applicantId: "person", createdAt: date, stages: Array.from({ length: 8 }, (_, i) => ({ id: `stage${i+1}`, stageOrder: i+1, status: "Approved", title: `Stage ${i+1}`, approvedAt: date })) };
  const tx = { hrEmployee: { findFirstOrThrow: vi.fn().mockResolvedValue(employee), findUniqueOrThrow: vi.fn().mockResolvedValue(employee), update: vi.fn() },
    hrPreHireConversion: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: "conversion" }) },
    hrRecruitmentHandover: { findFirstOrThrow: vi.fn().mockResolvedValue({ id: "handover", offerAcceptanceId: "accepted", offerAcceptance: { offer: { acceptedVersion: { id: "offer-version" } } } }), update: vi.fn() },
    hrFinalHiringDecision: { findFirst: vi.fn().mockResolvedValue({
      ...decision, id: "final-hr-decision", actorUserId: "hr", checklistSubmissionId: "checklist",
    }) },
    $executeRaw: vi.fn().mockResolvedValue(1),
    jobApplication: { findFirstOrThrow: vi.fn().mockResolvedValue(app), update: vi.fn() },
    hrCandidateEmployeeLink: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn() },
    hrEmployeeStatusHistory: { create: vi.fn() },
  };
  return { tx, app, run: (decisions: { finalHrApprovalId: string } | null = {
    finalHrApprovalId: "final-hr-decision",
  }) => completeReviewedRecruitment(tx as unknown as Prisma.TransactionClient,
    { organizationId: "org", applicationId: "app", actorUserId: "hr" }, undefined, decisions ?? undefined) };
}
describe("reviewed recruitment completion", () => {
  beforeEach(() => vi.clearAllMocks());
  it("records a checked primary decision and a pre-hire conversion on the same employee", async () => {
    const f = fixture();
    await f.run();
    expect(f.tx.hrEmployee.update).toHaveBeenCalledWith({ where: { id: "employee" }, data: { employmentStatus: "PRE_HIRE" } });
    expect(f.tx.hrPreHireConversion.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      employeeId: "employee", finalHrApprovalId: "final-hr-decision", convertedById: "hr",
    }) });
    expect(m.checklist).toHaveBeenCalledWith(f.tx, { stageId: "stage8", submissionId: "checklist" });
    expect(m.profile).toHaveBeenCalledWith(f.tx, { organizationId: "org", applicationId: "app", actorUserId: "hr" });
  });
  it("blocks unsupported verification before committing a conversion", async () => {
    const f = fixture();
    m.evidence.mockRejectedValueOnce(new Error("Right-to-work approval requires current attributable evidence."));
    await expect(f.run()).rejects.toThrow("Right-to-work");
    expect(f.tx.hrPreHireConversion.create).not.toHaveBeenCalled();
  });
  it("blocks a conversion when all vacancy openings are filled", async () => {
    const f = fixture();
    f.tx.$executeRaw.mockResolvedValue(0);
    await expect(f.run()).rejects.toThrow("no remaining hiring capacity");
    expect(f.tx.hrPreHireConversion.create).not.toHaveBeenCalled();
  });
  it("is idempotent for an already connected record", async () => {
    const f = fixture(); f.tx.hrPreHireConversion.findUnique.mockResolvedValue({
      id: "existing", organizationId: "org", applicationId: "app", companyApprovalId: "company", finalHrApprovalId: "final",
    } as never);
    expect(await f.run()).toMatchObject({ id: "existing" }); expect(m.evidence).not.toHaveBeenCalled(); expect(f.tx.hrPreHireConversion.create).not.toHaveBeenCalled();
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
      expect(f.tx.hrPreHireConversion.create).not.toHaveBeenCalled();
    }
  });
  it("prevents alternate entry points from creating a conversion without recorded approvals", async () => {
    const f = fixture();
    await expect(f.run(null)).rejects.toThrow("Record a primary administrator decision");
    expect(f.tx.hrPreHireConversion.create).not.toHaveBeenCalled();
  });
  it("rejects a decision recorded by a different actor", async () => {
    const f = fixture();
    f.tx.hrFinalHiringDecision.findFirst.mockResolvedValue({ actorUserId: "other", checklistSubmissionId: "checklist",
      offerVersionId: "offer-version", offerAcceptanceId: "accepted" });
    await expect(f.run()).rejects.toThrow("primary administrator's decision");
    expect(f.tx.hrPreHireConversion.create).not.toHaveBeenCalled();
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
