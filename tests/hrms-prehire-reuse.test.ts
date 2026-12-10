import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
const access = vi.hoisted(() => vi.fn());
vi.mock("@/lib/hr/recruitment/stage-access", () => ({ assertRecruitmentStageAccess: access }));
import { convertApprovedHandoverToPreHire } from "../src/lib/hr/recruitment/prehire";

const input = { organizationId: "org", handoverId: "handover", actorUserId: "hr", idempotencyKey: "retry" };
function fixture(conversion: { id: string; employeeId: string } | null) {
  const tx = {
    hrRecruitmentHandover: { findFirstOrThrow: vi.fn().mockResolvedValue({ applicationId: "app" }) },
    hrPreHireConversion: { findFirst: vi.fn().mockResolvedValue(conversion) },
  };
  return { tx, run: () => convertApprovedHandoverToPreHire(tx as unknown as Prisma.TransactionClient, input) };
}

describe("pre-hire keeps one governed conversion", () => {
  it("requires current final HR review and independent company approval for first conversion", async () => {
    const { tx, run } = fixture(null);
    await expect(run()).rejects.toThrow("independent company approval to create a pre-hire");
    expect(tx.hrRecruitmentHandover.findFirstOrThrow).toHaveBeenCalledWith({
      where: { id: "handover", organizationId: "org" }, select: { applicationId: true },
    });
  });
  it("returns the authoritative prior conversion and reuses its employee identity", async () => {
    const conversion = { id: "existing-conversion", employeeId: "same-employee" };
    const { tx, run } = fixture(conversion);
    await expect(run()).resolves.toBe(conversion);
    expect(access).toHaveBeenCalledWith(tx, expect.objectContaining({ organizationId: "org", applicationId: "app", actorUserId: "hr", stage: 8 }));
    expect(tx.hrPreHireConversion.findFirst).toHaveBeenCalledExactlyOnceWith({ where: {
      organizationId: "org", handoverId: "handover", applicationId: "app", companyApprovalId: { not: null }, finalHrApprovalId: { not: null },
    } });
  });
  it("requires scoped stage authority to reuse the conversion", async () => {
    const { tx, run } = fixture({ id: "existing-conversion", employeeId: "same-employee" });
    access.mockRejectedValueOnce(new Error("Unassigned reviewer"));
    await expect(run()).rejects.toThrow("Unassigned reviewer");
    expect(tx.hrPreHireConversion.findFirst).not.toHaveBeenCalled();
  });
});
