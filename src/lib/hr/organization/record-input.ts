import { z } from "zod";
import { invertedSalaryFields, optionalSalary } from "./salary";

export const structureKind = z.enum(["legal-entity", "business-unit", "division", "location", "cost-center", "job-family", "job", "grade"]);
export type StructureKind = z.infer<typeof structureKind>;

export const structureLabels: Record<StructureKind, string> = {
  "legal-entity": "Legal entity", "business-unit": "Business unit", division: "Division",
  location: "Location", "cost-center": "Cost center", "job-family": "Job family", job: "Job", grade: "Grade",
};

export function structurePath(kind: StructureKind) {
  return "/hr/admin/" + (kind === "legal-entity" ? "legal-entities" : kind === "job-family" ? "job-families" : kind + "s");
}

export const recordCode = z.string().trim().min(2, "Enter at least two characters.").max(32).regex(/^[A-Za-z0-9_-]+$/, "Use letters, numbers, hyphens or underscores.").transform(value => value.toUpperCase());
export const structureName = z.string().trim().min(2, "Enter at least two characters.").max(160);
export const recordId = z.string().cuid("Select a valid record.");
export const managementReason = z.string().trim().min(3, "Enter a reason of at least three characters.").max(500);
export const hierarchyKind = z.enum(["business-unit", "division", "location", "cost-center"]);
export const placementFields = {
  legalEntityId: recordId,
  businessUnitId: recordId,
  divisionId: recordId,
  locationId: recordId,
  costCenterId: recordId,
  gradeId: recordId,
  jobProfileId: recordId,
};
const record = z.object({ code: recordCode, name: structureName });
const currency = z.string().trim().regex(/^[a-zA-Z]{3}$/, "Enter a three-letter currency code.").transform(value => value.toUpperCase());
const geography = {
  countryCode: z.string().trim().regex(/^[a-zA-Z]{2}$/, "Enter a two-letter country code.").transform(value => value.toUpperCase()),
  timezone: z.string().trim().min(3).max(80).refine(value => {
    try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
  }, "Enter a valid time zone, such as Africa/Lagos."),
};
const dated = record.extend({ effectiveFrom: z.iso.date({ message: "Enter a valid effective date." }).transform(value => new Date(value)).default(() => new Date()) });
export const legalEntityFields = record.extend({ ...geography, currency });
export const gradeFields = record.extend({
  level: z.string().regex(/^\d{1,10}$/, "Enter a positive whole-number level.").transform(Number).pipe(z.number().int().min(1).max(2147483647)),
  currency,
  minimumSalary: optionalSalary,
  midpointSalary: optionalSalary,
  maximumSalary: optionalSalary,
}).superRefine((input, context) => {
  for (const field of invertedSalaryFields(input, ["minimumSalary", "midpointSalary", "maximumSalary"])) {
    context.addIssue({ code: "custom", path: [field], message: "Salary amounts must increase from minimum to maximum." });
  }
});
export const jobFamilyFields = record;

const optionalParent = { parentId: recordId.or(z.literal("")).optional().transform(value => value || undefined) };
export const structureCreateInput = z.discriminatedUnion("kind", [
  legalEntityFields.extend({ kind: z.literal("legal-entity"), effectiveFrom: dated.shape.effectiveFrom }),
  dated.extend({ kind: z.literal("business-unit"), legalEntityId: recordId, ...optionalParent }),
  dated.extend({ kind: z.literal("division"), businessUnitId: recordId, ...optionalParent }),
  dated.extend({ kind: z.literal("location"), legalEntityId: recordId, ...geography, ...optionalParent, locationType: z.enum(["HEAD_OFFICE", "REGIONAL_OFFICE", "BRANCH", "CLIENT_SITE", "REMOTE", "VIRTUAL"]) }),
  dated.extend({ kind: z.literal("cost-center"), legalEntityId: recordId, currency, ...optionalParent }),
  jobFamilyFields.extend({ kind: z.literal("job-family") }),
  record.extend({ kind: z.literal("job"), jobFamilyId: recordId }),
  gradeFields.extend({ kind: z.literal("grade") }),
]);

export function activeOn(date: Date) {
  return { status: "ACTIVE" as const, effectiveFrom: { lte: date }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: date } }] };
}
