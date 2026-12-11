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
const offerFields = {
  positionId: selectId("open position"),
  positionTitle: z.string().trim().min(2, "Enter a position title of at least two characters.").max(160),
  departmentId: selectId("department"),
  managerId: optionalId("manager"),
  legalEntityId: selectId("legal entity"),
  employmentType: z.enum(["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN", "TEMPORARY"], { message: "Select an employment type." }),
  gradeId: optionalId("grade"),
  salary,
  currency: z.string().trim().regex(/^[A-Za-z]{3}$/, "Enter a three-letter currency code.").transform(value => value.toUpperCase()),
  payFrequency: z.string().trim().min(1, "Enter the pay frequency.").max(40),
  location: z.string().trim().max(160).optional(),
  workMode: z.enum(["REMOTE", "HYBRID", "ONSITE"], { message: "Select a work mode." }),
  start: employmentStartInput,
  probationPeriod: z.string().trim().max(80).optional(),
  contractType: z.string().trim().min(1, "Enter the contract type.").max(80),
};

export const offerVersionInput = z.object({
  ...offerFields,
  expiresAt: expiry,
  allowances: z.record(z.string(), z.unknown()).default({}),
  benefits: z.record(z.string(), z.unknown()).default({}),
  terms: z.record(z.string(), z.unknown()).default({}),
});

export const offerDraftInput = z.object({
  ...offerFields,
  applicationId: selectId("application"),
  expectedApplicationVersion: z.coerce.number().int().positive(),
  expiresAt: localDateTime,
  terms: z.string().trim().min(3, "Enter at least three characters of applicant-visible terms."),
});

export function resolveOfferExpiry(value: Date | string, timezone: string, now = new Date()) {
  let expiresAt: Date;
  if (typeof value === "string") {
    const [year, month, day, hour, minute] = value.split(/[-T:]/).map(Number);
    try { expiresAt = zonedDateTime({ year, month, day, hour, minute, second: 0, millisecond: 0 }, timezone); }
    catch { throw new OfferInputError("expiresAt", "Choose a valid, unambiguous expiry in the approved worksite timezone."); }
  } else expiresAt = value;
  if (expiresAt <= now) throw new OfferInputError("expiresAt", "Offer expiry must be in the future in the approved worksite timezone.");
  return expiresAt;
}
