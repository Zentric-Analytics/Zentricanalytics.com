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
  startDate: Date;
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
  if (term.startKind === "DATE_TIME" && term.startLocalDate && term.startLocalTime && term.startTimezone) {
    return `${term.startLocalDate} at ${term.startLocalTime} (${term.startTimezone}, ${term.startDate.toISOString()})`;
  }
  return `${term.startDate.toISOString()} (recorded UTC start)`;
}

export function hasGovernedEmploymentStart(term: StoredEmploymentStart) {
  return Boolean((term.startKind === "DATE_ONLY" || term.startKind === "DATE_TIME") &&
    term.startLocalDate && term.startTimezone && term.startWorksiteId && term.startPolicyId &&
    (term.startKind === "DATE_ONLY" || term.startLocalTime) &&
    (term.startLateMode === "RUN_WHEN_READY" || term.startLateMode === "MANUAL_REVIEW") &&
    Number.isInteger(term.startGraceMinutes) && term.startGraceMinutes! >= 0 &&
    Number.isFinite(term.startDate.getTime()));
}

export async function resolveEmploymentStart(
  tx: Prisma.TransactionClient,
  scope: { organizationId: string; worksiteId: string; legalEntityId: string },
  input: z.infer<typeof employmentStartInput>,
  now = new Date(),
) {
  const owner = await tx.hrFinalHiringOwner.findUnique({ where: { organizationId: scope.organizationId }, select: { userId: true } });
  if (!owner) throw new EmploymentStartError("applicationId", "Company owner authority must be configured before authoring employment start terms.");
  const [worksite, policies] = await Promise.all([
    tx.hrLocation.findFirst({
      where: { id: scope.worksiteId, organizationId: scope.organizationId, legalEntityId: scope.legalEntityId,
        status: "ACTIVE", effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
    }),
    tx.hrEmploymentStartPolicy.findMany({
      where: { organizationId: scope.organizationId, worksiteId: scope.worksiteId, approvedById: owner.userId, approvedAt: { lte: now }, effectiveFrom: { lte: now },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
      take: 2,
    }),
  ]);
  const policy = policies.length === 1 ? policies[0] : null;
  if (!worksite || !policy || policy.timezone !== worksite.timezone || !policy.approvalReference.trim() ||
      !["RUN_WHEN_READY", "MANUAL_REVIEW"].includes(policy.lateMode) || policy.scheduledGraceMinutes < 0 ||
      !/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(policy.timezone)) {
    throw new EmploymentStartError("applicationId", "An effective approved start policy matching the assigned worksite is required.");
  }
  const time = input.kind === "DATE_ONLY" ? policy.dateOnlyLocalTime : input.time;
  if (!time || !localTime.test(time)) throw new EmploymentStartError("startKind", "An approved worksite activation time is required for a date-only start.");
  const [year, month, day] = input.date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  let startDate: Date;
  try {
    startDate = zonedDateTime({ year, month, day, hour, minute, second: 0, millisecond: 0 }, policy.timezone);
  } catch {
    throw new EmploymentStartError("startDate", "This local start is invalid or ambiguous in the approved worksite timezone. Choose an unambiguous time or request policy review.");
  }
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

export async function requireCurrentOfferStartPolicy(tx: Prisma.TransactionClient, organizationId: string, term: StoredEmploymentStart, now = new Date()) {
  if (!hasGovernedEmploymentStart(term)) throw new Error("Create and approve a new offer version with a governed worksite start before issuing.");
  const owner = await tx.hrFinalHiringOwner.findUnique({ where: { organizationId }, select: { userId: true } });
  const policy = owner && await tx.hrEmploymentStartPolicy.findFirst({
    where: {
      id: term.startPolicyId!, organizationId, worksiteId: term.startWorksiteId!, timezone: term.startTimezone!,
      approvedById: owner.userId, approvedAt: { lte: now }, effectiveFrom: { lte: now },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
      lateMode: term.startLateMode!, scheduledGraceMinutes: term.startGraceMinutes!,
    }, select: { id: true },
  });
  if (!policy) throw new Error("The approved worksite start policy changed. Create a new offer version for review.");
}
