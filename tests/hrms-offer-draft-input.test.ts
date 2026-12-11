import { describe, expect, it } from "vitest";
import { offerDraftInput, resolveOfferExpiry } from "../src/lib/hr/recruitment/offer-input";

const id = "c123456789012345678901234";
const draft = {
  applicationId: id, expectedApplicationVersion: "2", positionId: id, departmentId: id,
  legalEntityId: id, positionTitle: "Engineer", employmentType: "FULL_TIME",
  workMode: "HYBRID", contractType: "PERMANENT", payFrequency: "MONTHLY",
  salary: "1234.57", currency: "ngn", expiresAt: "2035-02-01T12:30",
  terms: "Synthetic contractual terms", start: { kind: "DATE_ONLY", date: "2035-02-02" },
};

describe("offer draft input", () => {
  it("preserves decimal salary and does not coerce an optional blank identifier", () => {
    expect(offerDraftInput.parse({ ...draft, managerId: "", gradeId: "" })).toMatchObject({
      salary: "1234.57", currency: "NGN", managerId: undefined, gradeId: undefined,
    });
  });
  it("assigns a stale or missing contractual time to the specific field", () => {
    for (const start of [{ ...draft.start, time: "09:30" }, { ...draft.start, kind: "DATE_TIME" }]) {
      const result = offerDraftInput.safeParse({ ...draft, start });
      expect(result.error?.issues[0]?.path).toEqual(["start", "time"]);
    }
  });
  it("interprets expiry in the worksite timezone and rejects an ambiguous hour", () => {
    expect(resolveOfferExpiry(draft.expiresAt, "Africa/Lagos", new Date("2035-01-01")).toISOString()).toBe("2035-02-01T11:30:00.000Z");
    expect(() => resolveOfferExpiry("2026-11-01T01:30", "America/New_York", new Date("2026-01-01"))).toThrow("unambiguous");
    expect(() => resolveOfferExpiry(draft.expiresAt, "Africa/Lagos", new Date("2035-02-01T11:45Z"))).toThrow("future");
  });
});
