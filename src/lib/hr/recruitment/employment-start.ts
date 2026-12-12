import type { Prisma } from "@prisma/client";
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

type StartScope = { organizationId: string; worksiteId: string; legalEntityId: string };
type StartConfigurationIssue = "owner_missing" | "worksite_invalid" | "timezone_invalid" | "policy_missing" | "policy_overlap" | "policy_invalid";

const startConfigurationMessages: Record<StartConfigurationIssue, string> = {
  owner_missing: "Company owner authority must be configured before authoring employment start terms.",
  worksite_invalid: "An active worksite in the offer's legal entity is required.",
  timezone_invalid: "The assigned worksite needs a valid time zone before authoring employment start terms.",
  policy_missing: "The assigned worksite needs a current employment start policy approved by the company owner.",
  policy_overlap: "More than one approved employment start policy applies to this worksite. Ask the company owner to resolve the overlap.",
  policy_invalid: "The approved worksite start policy needs review. Its time zone, approval reference or activation settings do not meet the release requirements.",
};

async function readEmploymentStartConfiguration(tx: Prisma.TransactionClient, scope: StartScope, now: Date) {
  const owner = await tx.hrFinalHiringOwner.findUnique({ where: { organizationId: scope.organizationId }, select: { userId: true } });
  if (!owner) return { issue: "owner_missing" as const };
  const [worksite, policies] = await Promise.all([
    tx.hrLocation.findFirst({
      where: { id: scope.worksiteId, organizationId: scope.organizationId, legalEntityId: scope.legalEntityId,
        status: "ACTIVE", effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
    }),
    tx.hrEmploymentStartPolicy.findMany({
      where: { organizationId: scope.organizationId, worksiteId: scope.worksiteId, approvedById: owner.userId,
        approvedAt: { lte: now }, effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
      take: 2,
    }),
  ]);
  if (!worksite) return { issue: "worksite_invalid" as const };
  if (!usableWorksiteTimezone(worksite.timezone)) return { issue: "timezone_invalid" as const };
  const [policy] = policies;
  if (!policy) return { issue: "policy_missing" as const };
  if (policies.length > 1) return { issue: "policy_overlap" as const };
  if (policy.timezone !== worksite.timezone || !policy.approvalReference.trim() ||
      !["RUN_WHEN_READY", "MANUAL_REVIEW"].includes(policy.lateMode) || policy.scheduledGraceMinutes < 0) {
    return { issue: "policy_invalid" as const };
  }
  return { issue: null, worksite, policy };
}

export async function readEmploymentStartReadiness(tx: Prisma.TransactionClient, scope: StartScope, now = new Date()) {
  const config = await readEmploymentStartConfiguration(tx, scope, now);
  return config.issue ? { issue: config.issue, message: config.issue === "owner_missing"
    ? "Company owner authority is needed to approve a worksite activation policy."
    : startConfigurationMessages[config.issue] }
    : { issue: null, message: config.policy.dateOnlyLocalTime && localTime.test(config.policy.dateOnlyLocalTime)
      ? "The approved worksite policy supports both start types."
      : "A date-and-time start can use the approved policy. A date-only start also needs an approved local activation time." };
}

function resolveLocalStart(date: string, time: string, timezone: string) {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  let startDate: Date;
  try {
    startDate = zonedDateTime({ year, month, day, hour, minute, second: 0, millisecond: 0 }, timezone);
  } catch {
    throw new EmploymentStartError("startDate", "This local start is invalid or ambiguous in the approved worksite timezone. Choose an unambiguous time or request policy review.");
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

/** Contractual drafts can exist before an owner-approved activation snapshot is available. */
export async function resolveDraftEmploymentStart(
  tx: Prisma.TransactionClient,
  scope: StartScope,
  input: z.infer<typeof employmentStartInput>,
  worksiteTimezone: string,
  now = new Date(),
) {
  if (!usableWorksiteTimezone(worksiteTimezone)) {
    throw new EmploymentStartError("applicationId", startConfigurationMessages.timezone_invalid);
  }
  const contract = {
    startKind: input.kind,
    startLocalDate: input.date,
    startLocalTime: input.kind === "DATE_TIME" ? input.time! : null,
    startTimezone: worksiteTimezone,
    startWorksiteId: scope.worksiteId,
  };
  const contractualInstant = contract.startLocalTime ? resolveLocalStart(input.date, contract.startLocalTime, worksiteTimezone) : null;
  const config = await readEmploymentStartConfiguration(tx, scope, now);
  const unbound = { ...contract, startDate: contractualInstant, startPolicyId: null, startLateMode: null, startGraceMinutes: null };
  if (config.issue || config.worksite.timezone !== worksiteTimezone) return unbound;

  const activationTime = contractualInstant ? null : config.policy.dateOnlyLocalTime;
  let startDate = contractualInstant;
  if (!startDate) {
    if (!activationTime || !localTime.test(activationTime)) return unbound;
    try {
      startDate = resolveLocalStart(input.date, activationTime, worksiteTimezone);
    } catch (error) {
      if (error instanceof EmploymentStartError) return unbound;
      throw error;
    }
  }
  return { ...contract, startDate, startPolicyId: config.policy.id,
    startLateMode: config.policy.lateMode, startGraceMinutes: config.policy.scheduledGraceMinutes };
}

export async function resolveEmploymentStart(
  tx: Prisma.TransactionClient,
  scope: StartScope,
  input: z.infer<typeof employmentStartInput>,
  now = new Date(),
) {
  const config = await readEmploymentStartConfiguration(tx, scope, now);
  if (config.issue) throw new EmploymentStartError("applicationId", startConfigurationMessages[config.issue]);
  const { worksite, policy } = config;
  const time = input.kind === "DATE_ONLY" ? policy.dateOnlyLocalTime : input.time;
  if (!time || !localTime.test(time)) throw new EmploymentStartError("startKind", "An approved worksite activation time is required for a date-only start.");
  const startDate = resolveLocalStart(input.date, time, policy.timezone);
  return {
    startDate,
    startKind: input.kind,
    startLocalDate: input.date,
    startLocalTime: input.kind === "DATE_TIME" ? time : null,
    startTimezone: policy.timezone,
    startWorksiteId: worksite.id,
    startPolicyId: policy.id,
    startLateMode: policy.lateMode,
    startGraceMinutes: policy.scheduledGraceMinutes,
  };
}

export async function readOfferStartIssuanceIssue(tx: Prisma.TransactionClient, organizationId: string, term: StoredEmploymentStart & { employerName?: string | null; workplaceCountry?: string | null }, now = new Date()) {
  if (isContractualOffer(term)) return null;
  if (!hasGovernedEmploymentStart(term)) return "Issuance requires an approved activation snapshot on this version. Once the worksite policy is ready, create and approve a new Offer version.";
  const owner = await tx.hrFinalHiringOwner.findUnique({ where: { organizationId }, select: { userId: true } });
  const policy = owner && await tx.hrEmploymentStartPolicy.findFirst({
    where: {
      id: term.startPolicyId!, organizationId, worksiteId: term.startWorksiteId!, timezone: term.startTimezone!,
      approvedById: owner.userId, approvedAt: { lte: now }, effectiveFrom: { lte: now },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
      lateMode: term.startLateMode!, scheduledGraceMinutes: term.startGraceMinutes!,
    }, select: { id: true },
  });
  return policy ? null : "The approved worksite start policy changed. Create a new offer version for review.";
}

export async function requireCurrentOfferStartPolicy(tx: Prisma.TransactionClient, organizationId: string, term: StoredEmploymentStart, now = new Date()) {
  const issue = await readOfferStartIssuanceIssue(tx, organizationId, term, now);
  if (issue || !term.startDate) throw new Error(issue ?? "The offer needs a recorded start instant before issuance.");
  return term.startDate;
}
