import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { isSelectable } from "../src/lib/candidate-portal-state";
import type { StageStatus } from "../src/lib/hiring";

describe("candidate portal selected-stage workspaces", () => {
  const portal = (readFileSync("src/app/track/portal/page.tsx", "utf8") + readFileSync("src/app/track/portal/Stage2Form.tsx", "utf8"));
  const actions = readFileSync("src/app/track/actions.ts", "utf8");

  it("renders real Stage 2, Stage 3, and Stage 4 workspaces with backend actions", () => {
    expect(portal).toContain('from "../actions"');
    expect(portal).toContain("action={submitStage2}");
    expect(portal).toContain('name="fullLegalName"');
    expect(portal).toContain('name="primaryIdDocument"');
    expect(portal).toContain("action={submitStage3}");
    expect(portal).toContain("Availability / confirmation");
    expect(portal).toContain("action={submitOfferDecision}");
    expect(portal).toContain("Accept exact offer");
    expect(portal).toContain("Decline offer");
    expect(portal).toContain(
      "Offer details will appear here when released by admin.",
    );
  });

  it("defaults to the best next candidate-actionable stage before review-only stages", () => {
    expect(portal).toContain(
      "const bestNextActionableStage = portalStages.find",
    );
    expect(portal).toContain("isCandidateActionable(stage.status)");
    expect(portal).toContain(
      "requestedStage && (isSelectable(requestedStage.status)",
    );
    expect(portal).toContain(
      "Your initial application is under review. The next step will",
    );
    expect(portal).toContain("Stage 2 submitted and under review.");
    expect(portal).toContain("Stage 3 submitted and under review.");
  });

  it("preserves selected stage on candidate action redirects", () => {
    expect(actions).toContain('success: "stage2_submitted"');
    expect(actions).toContain('success: "stage3_submitted"');
    expect(actions).toContain('success: "offer_accepted"');
    expect(actions).toContain('success: "offer_declined"');
  });

  it("uses precomputed status helper booleans for review paths", () => {
    expect(portal).toContain('from "@/lib/candidate-portal-state"');
    expect(portal).toContain(
      "const selectedStageIsReview = isReviewStageStatus(selectedStageStatus);",
    );
    expect(portal).toContain("selectedStageIsReview ? (");
    expect(portal).toContain("Stage 3 submitted and under review.");
    expect(portal).not.toContain('selectedStageStatus === "Submitted"');
    expect(portal).not.toContain('selectedStageStatus === "Under Review"');
  });

  it("keeps selectable statuses broad and documents admin-review only", () => {
    for (const status of [
      "Correction Requested",
      "Submitted",
      "Under Review",
      "Rejected",
    ]) {
      expect(isSelectable(status as StageStatus)).toBe(true);
    }
    expect(portal).not.toContain("Application Documents");
    expect(portal).not.toContain(
      "Submitted documents are available for admin review. You can track your application status here.",
    );
    expect(portal).not.toContain("/api/candidate/documents");
    expect(portal).not.toContain("<<<<<<<");
    expect(portal).not.toContain("=======");
    expect(portal).not.toContain(">>>>>>>");
  });
});
