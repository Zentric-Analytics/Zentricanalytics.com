import { z } from "zod";
import { zonedDateTime } from "@/lib/zoned-calendar";

export class EmploymentStartError extends Error {
  constructor(readonly field: string, message: string) { super(message); }
}

const localTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export const employmentStartInput = z.object({
  kind: z.enum(["DATE_ONLY", "DATE_TIME"]),
  date: z.iso.date({ message: "Enter a valid contractual start date." }),
  time: z.string().regex(localTime, "Enter a valid worksite local time.").optional(),
}).refine((value) => (value.kind === "DATE_TIME") === Boolean(value.time), {
  path: ["time"],
  message: "Enter a local time for a date-and-time start, or clear it for a date-only start.",
});

type StoredEmploymentStart = {
  startDate: Date | null;
  startKind?: string | null;
  startLocalDate?: string | null;
  startLocalTime?: string | null;
  startTimezone?: string | null;
  startWorksiteId?: string | null;
  startPolicyId?: string | null;
  startLateMode?: string | null;
  startGraceMinutes?: number | null;
};

export function formatEmploymentStart(term: StoredEmploymentStart) {
  if (term.startKind === "DATE_ONLY" && term.startLocalDate && term.startTimezone) {
    return `${term.startLocalDate} (${term.startTimezone}, date only)`;
  }
  if (term.startKind === "DATE_TIME" && term.startLocalDate && term.startLocalTime && term.startTimezone && term.startDate) {
    return `${term.startLocalDate} at ${term.startLocalTime} (${term.startTimezone}, ${term.startDate.toISOString()})`;
  }
  return term.startDate ? `${term.startDate.toISOString()} (recorded UTC start)` : "Contractual start unavailable";
}

export function hasGovernedEmploymentStart<T extends StoredEmploymentStart>(term: T): term is T & { startDate: Date } {
  return Boolean((term.startKind === "DATE_ONLY" || term.startKind === "DATE_TIME") &&
    term.startLocalDate && term.startTimezone && term.startWorksiteId && term.startPolicyId &&
    (term.startKind === "DATE_ONLY" || term.startLocalTime) &&
    (term.startLateMode === "RUN_WHEN_READY" || term.startLateMode === "MANUAL_REVIEW") &&
    Number.isInteger(term.startGraceMinutes) && term.startGraceMinutes! >= 0 &&
    term.startDate && Number.isFinite(term.startDate.getTime()));
}

export function usableWorksiteTimezone(timezone: string) {
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(timezone)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
    return true;
  } catch { return false; }
}

function resolveLocalStart(date: string, time: string, timezone: string) {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  let startDate: Date;
  try {
    startDate = zonedDateTime({ year, month, day, hour, minute, second: 0, millisecond: 0 }, timezone);
  } catch {
    throw new EmploymentStartError("startDate", "This local start is invalid or ambiguous in the workplace time zone. Choose an unambiguous time.");
  }
  return startDate;
}

/** Contractual terms without an operational activation policy or worksite catalogue. */
export function resolveContractualEmploymentStart(input: z.infer<typeof employmentStartInput>, timezone: string) {
  if (!usableWorksiteTimezone(timezone)) throw new EmploymentStartError("timezone", "Enter a valid workplace time zone, for example Africa/Lagos.");
  const local = input.kind === "DATE_TIME" ? input.time! : null;
  return {
    startKind: input.kind, startLocalDate: input.date, startLocalTime: local, startTimezone: timezone,
    startDate: local ? resolveLocalStart(input.date, local, timezone) : null,
  };
}

export function isContractualOffer(term: StoredEmploymentStart & { employerName?: string | null; workplaceCountry?: string | null }) {
  return Boolean(term.employerName && term.workplaceCountry && term.startLocalDate && term.startTimezone &&
    (term.startKind === "DATE_ONLY" && term.startDate === null ||
      term.startKind === "DATE_TIME" && term.startLocalTime && term.startDate));
}

export function contractualStartReached(
  term: StoredEmploymentStart & { employerName?: string | null; workplaceCountry?: string | null },
  now: Date,
) {
  if (!isContractualOffer(term)) return false;
  if (term.startKind === "DATE_TIME") return Boolean(term.startDate && term.startDate <= now);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: term.startTimezone!, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const value = (key: string) => parts.find(part => part.type === key)?.value;
  return `${value("year")}-${value("month")}-${value("day")}` >= term.startLocalDate!;
}

export function readOfferStartIssuanceIssue(term: StoredEmploymentStart & { employerName?: string | null; workplaceCountry?: string | null }) {
  return isContractualOffer(term) ? null :
    "Create and approve a new Offer version with the employer, workplace and contractual start terms.";
}
