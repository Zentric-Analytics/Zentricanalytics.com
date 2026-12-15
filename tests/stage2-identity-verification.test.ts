import { describe, expect, it } from "vitest";
import { resolveStage2IdentityExpiry } from "../src/lib/hr/recruitment/stage2-identity";
import { StageAuthorityError } from "../src/lib/hr/recruitment/stage-authority-error";
import { stage8ChecklistKeys } from "../src/lib/hiring";
import { stage8ChecklistDeclarationKeys } from "../src/app/admin/applications/[id]/Stage8ChecklistControls";

describe("Stage 2 identity verification validity", () => {
  const now = new Date("2026-12-15T12:00:00.000Z");

  it("requires an explicit expiry date or an explicit no-expiry finding for verification", () => {
    expect(() => resolveStage2IdentityExpiry("VERIFIED", undefined, false, now)).toThrow(StageAuthorityError);
    expect(resolveStage2IdentityExpiry("VERIFIED", "2030-01-01", false, now)?.toISOString()).toBe("2030-01-01T23:59:59.999Z");
    expect(resolveStage2IdentityExpiry("VERIFIED", undefined, true, now)).toBeNull();
  });

  it("rejects invalid calendar dates and expired identity documents", () => {
    expect(() => resolveStage2IdentityExpiry("VERIFIED", "2027-02-30", false, now)).toThrow(StageAuthorityError);
    expect(() => resolveStage2IdentityExpiry("VERIFIED", "2026-12-14", false, now)).toThrow(StageAuthorityError);
    expect(resolveStage2IdentityExpiry("VERIFIED", "2026-12-15", false, now)?.toISOString()).toBe("2026-12-15T23:59:59.999Z");
  });

  it("does not attach an eligibility expiry to a negative decision", () => {
    expect(resolveStage2IdentityExpiry("NOT_VERIFIED", undefined, false, now)).toBeNull();
  });

  it("keeps the interactive final approval checklist exactly aligned with the server schema", () => {
    expect(stage8ChecklistDeclarationKeys).toEqual(stage8ChecklistKeys);
  });
});
