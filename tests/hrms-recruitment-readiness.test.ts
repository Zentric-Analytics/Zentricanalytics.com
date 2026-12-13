import { expect, it } from "vitest";
import { usableWorksiteTimezone } from "../src/lib/hr/recruitment/employment-start";
it("recognizes usable worksite time zones", () => {
  expect(usableWorksiteTimezone("Africa/Lagos")).toBe(true);
  expect(usableWorksiteTimezone("UTC")).toBe(true);
  expect(usableWorksiteTimezone("Invalid/Unknown")).toBe(false);
});
