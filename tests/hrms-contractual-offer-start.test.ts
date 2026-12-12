import type { Prisma } from "@prisma/client";
import { expect, it } from "vitest";
import {
  employmentStartInput, formatEmploymentStart, hasGovernedEmploymentStart, readOfferStartIssuanceIssue, resolveDraftEmploymentStart,
} from "../src/lib/hr/recruitment/employment-start";

const scope = { organizationId: "tenant", legalEntityId: "entity", worksiteId: "site" };
const date = "2035-02-20";
const tx = (owner: boolean, policies: object[] = [], timezone = "Africa/Lagos") => ({
  hrFinalHiringOwner: { findUnique: async () => owner ? { userId: "owner" } : null },
  hrLocation: { findFirst: async () => ({ timezone }) },
  hrEmploymentStartPolicy: { findMany: async () => policies, findFirst: async () => policies[0] ?? null },
}) as unknown as Prisma.TransactionClient;

it("stores the calendar date without any placeholder time or activation values", async () => {
  const start = await resolveDraftEmploymentStart(tx(false), scope, { kind: "DATE_ONLY", date }, "Africa/Lagos");
  expect(start).toMatchObject({
    startDate: null, startLocalDate: date, startLocalTime: null, startTimezone: "Africa/Lagos", startWorksiteId: "site",
    startPolicyId: null, startLateMode: null, startGraceMinutes: null,
  });
  expect(formatEmploymentStart(start)).toBe(date + " (Africa/Lagos, date only)");
  expect(hasGovernedEmploymentStart(start)).toBe(false);
  expect(await readOfferStartIssuanceIssue(tx(false), "tenant", start)).toContain("Issuance requires an approved activation snapshot");
});

it("stores the supplied local time with the independently calculated UTC instant", async () => {
  const start = await resolveDraftEmploymentStart(tx(true), scope, { kind: "DATE_TIME", date, time: "09:17" }, "Africa/Lagos");
  expect(start).toMatchObject({ startLocalDate: date, startLocalTime: "09:17", startTimezone: "Africa/Lagos", startPolicyId: null });
  expect(start.startDate?.toISOString()).toBe(date + "T08:17:00.000Z");
  expect(hasGovernedEmploymentStart(start)).toBe(false);
});

it("rejects invalid calendar dates and ambiguous or nonexistent local times without consulting a policy", async () => {
  expect(employmentStartInput.safeParse({ kind: "DATE_ONLY", date: "2035-02-30" }).success).toBe(false);
  for (const [date, time] of [["2026-11-01", "01:30"], ["2026-03-08", "02:30"]]) {
    await expect(resolveDraftEmploymentStart(tx(false), scope, { kind: "DATE_TIME", date, time }, "America/New_York"))
      .rejects.toMatchObject({ field: "startDate" });
  }
});

it("still binds usable approved policies to newly saved versions", async () => {
  const policy = { id: "policy", timezone: "Africa/Lagos", dateOnlyLocalTime: "08:00", approvalReference: "Test",
    lateMode: "MANUAL_REVIEW", scheduledGraceMinutes: 17 };
  const start = await resolveDraftEmploymentStart(tx(true, [policy]), scope, { kind: "DATE_ONLY", date }, "Africa/Lagos");
  expect(start.startDate?.toISOString()).toBe(date + "T07:00:00.000Z");
  expect(start).toMatchObject({ startPolicyId: "policy", startLateMode: "MANUAL_REVIEW", startGraceMinutes: 17, startLocalTime: null });
  expect(await readOfferStartIssuanceIssue(tx(true, [policy]), "tenant", start)).toBeNull();
});
