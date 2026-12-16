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
    usableWorksiteTimezone(term.startTimezone) &&
    (term.startKind === "DATE_ONLY" && term.startDate === null ||
      term.startKind === "DATE_TIME" && term.startLocalTime && term.startDate));
}

/** Employee DateTime columns retain a stable UTC date anchor for contractual
 * date-only starts. The accepted offer remains the authoritative local date. */
export function employeeDateAnchor(term: StoredEmploymentStart) {
  if (term.startKind === "DATE_TIME") return term.startDate;
  if (term.startKind !== "DATE_ONLY" || !term.startLocalDate) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(term.startLocalDate);
  if (!match) return null;
  const [, year, month, day] = match;
  const anchor = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return anchor.getUTCFullYear() === Number(year) && anchor.getUTCMonth() === Number(month) - 1 && anchor.getUTCDate() === Number(day)
    ? anchor : null;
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
