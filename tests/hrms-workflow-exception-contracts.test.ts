import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { classifyScreeningWaiver } from "../src/lib/hr/recruitment/screening-waivers";

describe("screening and offer exception presentation contracts", () => {
  it("invalidates an otherwise positive waiver after the allowed time or evidence changes", () => {
    const now = new Date("2026-12-01T00:00:00.000Z");
    const evidence = { outcome: "APPROVED", activityVersion: 2, currentVersion: 2, expiresAt: new Date("2026-12-02T00:00:00.000Z"),
      policyIsCurrent: true, evidenceMatches: true };
    expect(classifyScreeningWaiver(evidence, now)).toBe("WAIVED");
    expect(classifyScreeningWaiver({ ...evidence, activityVersion: 1 }, now)).toBe("EXPIRED");
    expect(classifyScreeningWaiver({ ...evidence, evidenceMatches: false }, now)).toBe("EXPIRED");
    expect(classifyScreeningWaiver({ ...evidence, policyIsCurrent: false }, now)).toBe("EXPIRED");
    expect(classifyScreeningWaiver(evidence, evidence.expiresAt)).toBe("EXPIRED");
    expect(classifyScreeningWaiver({ ...evidence, outcome: "REJECTED" }, now)).toBe("REJECTED");
  });

  it("binds the candidate's amendment response to the current cookie and exact proposed version", () => {
    const server = readFileSync("src/app/track/portal/offer-amendment-actions.ts", "utf8");
    const card = readFileSync("src/app/track/portal/OfferAmendmentCard.tsx", "utf8");
    expect(server).toContain("candidateSessionToken()");
    expect(server).toContain("applicationId: application.id, applicantId: application.applicantId");
    expect(server).toContain("FOR SHARE");
    expect(card).toContain('name="proposedOfferVersionId"');
    expect(card).toContain('name="expectedVersion"');
    expect(card).not.toMatch(/internalReason|approvedById|draftedById/);
  });

  it("exposes the ordinary staff actions on the scoped application screen", () => {
    const page = readFileSync("src/app/hr/admin/applications/[id]/RecruitmentTools.tsx", "utf8");
    const panel = readFileSync("src/app/hr/admin/applications/[id]/WorkflowExceptions.tsx", "utf8");
    expect(readFileSync("src/app/hr/recruitment/[id]/page.tsx", "utf8")).toContain("requireRecruitmentRead(id)");
    expect(page).toContain("<WorkflowExceptions applicationId={application.id}");
    expect(panel).toContain('actionName="screenWaiver"');
    expect(panel).toContain('actionName="draftAmendment"');
    expect(panel).toContain('actionName="reviewAmendment"');
  });
});
