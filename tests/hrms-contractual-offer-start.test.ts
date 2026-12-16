import { expect, it } from "vitest";
import { contractualStartReached, employeeDateAnchor, readOfferStartIssuanceIssue,
  resolveContractualEmploymentStart } from "../src/lib/hr/recruitment/employment-start";

it("issues a date-only offer without inventing an activation time", () => {
  const term = { ...resolveContractualEmploymentStart({ kind: "DATE_ONLY", date: "2035-02-02" }, "Africa/Lagos"),
    employerName: "Synthetic employer", workplaceCountry: "NG" };
  expect(term.startDate).toBeNull();
  expect(readOfferStartIssuanceIssue(term)).toBeNull();
  expect(contractualStartReached(term, new Date("2035-02-01T22:59:59Z"))).toBe(false);
  expect(contractualStartReached(term, new Date("2035-02-01T23:00:00Z"))).toBe(true);
});

it("preserves an exact local time and rejects ambiguous or nonexistent starts", () => {
  const term = resolveContractualEmploymentStart({ kind: "DATE_TIME", date: "2035-02-02", time: "09:17" }, "Africa/Lagos");
  expect(term.startDate?.toISOString()).toBe("2035-02-02T08:17:00.000Z");
  expect(() => resolveContractualEmploymentStart({ kind: "DATE_TIME", date: "2026-03-08", time: "02:30" }, "America/New_York")).toThrow("invalid or ambiguous");
  expect(() => resolveContractualEmploymentStart({ kind: "DATE_TIME", date: "2026-11-01", time: "01:30" }, "America/New_York")).toThrow("invalid or ambiguous");
});

it("uses an idempotent UTC date anchor for employee date fields while keeping offer terms authoritative", () => {
  const dateOnly = resolveContractualEmploymentStart({ kind: "DATE_ONLY", date: "2035-02-02" }, "Africa/Lagos");
  expect(employeeDateAnchor(dateOnly)?.toISOString()).toBe("2035-02-02T00:00:00.000Z");
  expect(employeeDateAnchor(dateOnly)).toEqual(employeeDateAnchor(dateOnly));
  const timed = resolveContractualEmploymentStart({ kind: "DATE_TIME", date: "2035-02-02", time: "09:17" }, "Africa/Lagos");
  expect(employeeDateAnchor(timed)).toEqual(timed.startDate);
  expect(employeeDateAnchor({ startKind: "DATE_ONLY", startLocalDate: "2035-02-30", startDate: null })).toBeNull();
});
