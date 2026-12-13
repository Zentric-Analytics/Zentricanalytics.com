import { z } from "zod";

const code = z.string().trim().min(2).max(32).regex(/^[A-Za-z0-9_-]+$/).transform((value) => value.toUpperCase());

export const employeeInput = z.object({
  employeeNumber: code,
  legalFirstName: z.string().trim().min(1).max(80),
  middleName: z.string().trim().max(80).optional().transform((value) => value || undefined),
  lastName: z.string().trim().min(1).max(80),
  preferredName: z.string().trim().max(80).optional().transform((value) => value || undefined),
  companyEmail: z.string().trim().email().max(180).optional().or(z.literal("")).transform((value) => value ? value.toLowerCase() : undefined),
  personalEmail: z.string().trim().email().max(180).optional().or(z.literal("")).transform((value) => value ? value.toLowerCase() : undefined),
  preferredNotificationEmail: z.string().trim().email().max(180).optional().or(z.literal("")).transform((value) => value ? value.toLowerCase() : undefined),
  companyEmailStatus: z.enum(["PENDING", "ACTIVE", "SUSPENDED", "DISABLED"]).default("PENDING"),
  phone: z.string().trim().max(40).optional().transform((value) => value || undefined),
  hireDate: z.coerce.date(),
  startDate: z.coerce.date().optional().or(z.literal("")).transform((value) => value === "" ? undefined : value),
  workMode: z.enum(["ONSITE", "HYBRID", "REMOTE"]).optional().or(z.literal("")).transform((value) => value || undefined),
  probationEndDate: z.coerce.date().optional().or(z.literal("")).transform((value) => value === "" ? undefined : value),
  confirmationDate: z.coerce.date().optional().or(z.literal("")).transform((value) => value === "" ? undefined : value),
  noticePeriodStartDate: z.coerce.date().optional().or(z.literal("")).transform((value) => value === "" ? undefined : value),
  notes: z.string().trim().max(2000).optional().transform((value) => value || undefined),
  employmentStatus: z.enum(["DRAFT", "ONBOARDING", "ACTIVE", "ON_LEAVE", "SUSPENDED", "NOTICE_PERIOD", "TERMINATED", "RESIGNED"]),
});

export const employeeCreateInput = employeeInput.extend({
  employeeNumber: z.union([code, z.literal("")]).optional().transform((value) => value || undefined),
});

export function lastFour(value: string) {
  const normalized = value.replace(/\s+/g, "");
  return normalized.length <= 4 ? normalized : normalized.slice(-4);
}
