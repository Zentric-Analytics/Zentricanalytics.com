import { z } from "zod";
import { zonedDateTime } from "@/lib/zoned-calendar";
import { optionalSalary } from "../organization/salary";
import { employmentStartInput } from "./employment-start";

export class OfferInputError extends Error {
  constructor(readonly field: string, message: string) { super(message); }
}

const selectId = (name: string) => z.string().cuid(`Select a valid ${name}.`);
const optionalId = (name: string) => selectId(name).or(z.literal("")).optional().transform(value => value || undefined);
const salary = optionalSalary.refine(value => value !== undefined && /[1-9]/.test(value), "Enter a salary greater than zero.").transform(value => value!);
const localDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Enter an expiry date and time.");
const expiry = z.union([z.date(), z.iso.datetime({ offset: true }).transform(value => new Date(value)), localDateTime])
  .refine(value => typeof value === "string" || value > new Date(), "Offer expiry must be in the future.");
const contractFields = {
  positionTitle: z.string().trim().min(2, "Enter a position title of at least two characters.").max(160),
  employmentType: z.enum(["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN", "TEMPORARY"], { message: "Select an employment type." }),
  salary,
  currency: z.string().trim().regex(/^[A-Za-z]{3}$/, "Enter a three-letter currency code.").transform(value => value.toUpperCase()),
  payFrequency: z.string().trim().min(1, "Enter the pay frequency.").max(40),
  location: z.string().trim().max(160).optional(),
  workMode: z.enum(["REMOTE", "HYBRID", "ONSITE"], { message: "Select a work mode." }),
  start: employmentStartInput,
  probationPeriod: z.string().trim().max(80).optional(),
  contractType: z.string().trim().min(1, "Enter the contract type.").max(80),
};

const offerFields = {
  ...contractFields,
  positionId: selectId("open position"),
  departmentId: selectId("department"),
  managerId: optionalId("manager"),
  legalEntityId: selectId("legal entity"),
  gradeId: optionalId("grade"),
};

const versionFields = {
  expiresAt: expiry,
  allowances: z.record(z.string(), z.unknown()).default({}),
  benefits: z.record(z.string(), z.unknown()).default({}),
  terms: z.record(z.string(), z.unknown()).default({}),
};
const draftFields = {
  applicationId: selectId("application"),
  expectedApplicationVersion: z.coerce.number().int().positive(),
  expiresAt: localDateTime,
  terms: z.string().trim().min(3, "Enter at least three characters of applicant-visible terms."),
};
const contractualFields = {
  ...contractFields,
  employerName: z.string().trim().min(2, "Enter the registered employer name.").max(160),
  workplaceCountry: z.string().trim().regex(/^[A-Za-z]{2}$/, "Enter the two-letter workplace country code.").toUpperCase(),
  timezone: z.string().trim().min(1, "Enter the contractual workplace time zone.").max(128),
  location: z.string().trim().min(2, "Enter the contractual workplace or remote work location.").max(160),
};
export const contractualOfferDraftInput = z.object({ ...contractualFields, ...draftFields });
export const offerDraftInput = z.object({ ...offerFields, ...draftFields });
export const offerVersionInput = z.union([
  z.object({ ...contractualFields, ...versionFields }),
  z.object({ ...offerFields, ...versionFields }),
]);
export type HistoricalOfferPlacementInput = z.output<z.ZodObject<typeof offerFields>>;

export function resolveOfferExpiry(value: Date | string, timezone: string, now = new Date()) {
  let expiresAt: Date;
  if (typeof value === "string") {
    const [year, month, day, hour, minute] = value.split(/[-T:]/).map(Number);
    try { expiresAt = zonedDateTime({ year, month, day, hour, minute, second: 0, millisecond: 0 }, timezone); }
    catch { throw new OfferInputError("expiresAt", "Choose a valid, unambiguous expiry in the contractual workplace time zone."); }
  } else expiresAt = value;
  if (expiresAt <= now) throw new OfferInputError("expiresAt", "Offer expiry must be in the future in the contractual workplace time zone.");
  return expiresAt;
}
