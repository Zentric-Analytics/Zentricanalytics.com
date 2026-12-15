import { describe, expect, it } from "vitest";
import { isValidJobPositionName } from "../src/lib/hr/organization/position-name";

describe("reusable job-position names", () => {
  it("rejects names below the contractual offer-title minimum", () => {
    expect(isValidJobPositionName("A")).toBe(false);
    expect(isValidJobPositionName(" ")).toBe(false);
  });

  it("accepts names that meet the contractual offer-title minimum", () => {
    expect(isValidJobPositionName("UX")).toBe(true);
    expect(isValidJobPositionName(" Backend Developer ")).toBe(true);
  });
});
