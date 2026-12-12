import { expect, it } from "vitest";
import { usableWorksiteTimezone, readEmploymentStartReadiness } from "../src/lib/hr/recruitment/employment-start";
import type { Prisma } from "@prisma/client";

const scope = { organizationId: "synthetic-tenant", legalEntityId: "synthetic-entity", worksiteId: "synthetic-location" };
const policy = {
  timezone: "Africa/Lagos", lateMode: "RUN_WHEN_READY", scheduledGraceMinutes: 30, approvalReference: "Test approval",
  dateOnlyLocalTime: null,
};
function db(policies: object[], timezone = "Africa/Lagos") {
  return {
    hrFinalHiringOwner: { findUnique: async () => ({ userId: "owner" }) },
    hrLocation: { findFirst: async () => ({ timezone }) },
    hrEmploymentStartPolicy: { findMany: async () => policies },
  } as unknown as Prisma.TransactionClient;
}

it("recognizes usable worksite time zones", () => {
  expect(usableWorksiteTimezone("Africa/Lagos")).toBe(true);
  expect(usableWorksiteTimezone("UTC")).toBe(true);
  expect(usableWorksiteTimezone("Invalid/Unknown")).toBe(false);
});

it("reports missing, overlapping and unready policies separately without inventing a date-only time", async () => {
  expect((await readEmploymentStartReadiness(db([]), scope)).issue).toBe("policy_missing");
  expect((await readEmploymentStartReadiness(db([policy, policy]), scope)).issue).toBe("policy_overlap");
  expect((await readEmploymentStartReadiness(db([policy], "Bad/Zone"), scope)).issue).toBe("timezone_invalid");
  expect((await readEmploymentStartReadiness(db([{ ...policy, timezone: "UTC" }]), scope)).issue).toBe("policy_invalid");
  expect(await readEmploymentStartReadiness(db([policy]), scope)).toMatchObject({ issue: null, message: expect.stringContaining("date-only start also needs") });
});
