import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { stageReviewAvailability } from "@/lib/hr/recruitment/stage-review";
import { historicalStageRepair } from "@/lib/hr/recruitment/stage-status";

const redirect = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ redirect }));
import ApplicationReviewEntry from "@/app/hr/admin/applications/[id]/page";

const application = { currentStageOrder: 2, status: "Candidate Information Required", recruitmentStatus: "UNDER_REVIEW", deletedAt: null };
const review = { application, stage: 2, status: "Under Review", submitted: true };

describe("primary recruitment review", () => {
  it("routes the recruitment register and old review bookmarks into the same stage workspace", async () => {
    const register = readFileSync("src/app/admin/applications/RecruitmentList.tsx", "utf8");
    expect(register).toContain('href={`/hr/recruitment/${application.id}`}>Open stage review');
    expect(register).not.toContain("/hr/admin/applications/");
    await ApplicationReviewEntry({ params: Promise.resolve({ id: "app-id" }), searchParams: Promise.resolve({ error: "stage_submission_changed" }) });
    expect(redirect).toHaveBeenCalledWith("/hr/recruitment/app-id?error=stage_submission_changed");
    expect(readFileSync("src/app/hr/recruitment/[id]/tools/page.tsx", "utf8")).toContain("requireRecruitmentRead(id)");
  });

  it("only offers normal review on the current submitted stage", () => {
    expect(stageReviewAvailability(review)).toBe("ready");
    expect(stageReviewAvailability({ ...review, stage: 1, status: "Approved" })).toBe("read-only");
    expect(stageReviewAvailability({ ...review, stage: 3, status: "Locked" })).toBe("read-only");
    expect(stageReviewAvailability({ ...review, status: "Correction Requested" })).toBe("waiting-for-submission");
    expect(stageReviewAvailability({ ...review, submitted: false })).toBe("waiting-for-submission");
    for (const status of ["ON_HOLD", "WITHDRAWN", "REJECTED"]) {
      expect(stageReviewAvailability({ ...review, application: { ...application, recruitmentStatus: status } })).toBe("read-only");
    }
  });

  it("distinguishes outstanding screening from a required candidate response", () => {
    const stage3 = { ...review, stage: 3, application: { ...application, currentStageOrder: 3 } };
    expect(stageReviewAvailability({ ...stage3, screeningOutstanding: true })).toBe("screening-outstanding");
    expect(stageReviewAvailability({ ...stage3, screeningNeedsSubmission: true, submitted: false })).toBe("waiting-for-submission");
    expect(stageReviewAvailability(stage3)).toBe("ready");
  });

  it("only exposes reconciliation where existing approval evidence is ahead of recruitment status", () => {
    const approved = [{ stageOrder: 1, status: "Approved", approvals: [{ action: "Approved" }] }];
    expect(historicalStageRepair({ ...application, vacancyId: "vacancy" }, approved, false).stage).toBeNull();
    const historical = { ...application, recruitmentStatus: "PENDING_REVIEW", vacancyId: "vacancy" };
    expect(historicalStageRepair(historical, approved, false).stage).toBe(1);
    expect(historicalStageRepair(historical, approved, true).stage).toBeNull();
  });
});
