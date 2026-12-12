import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { activateReadyEmployee, EmployeeActivationBlock, requireEmployeeActivationOperator } from "./prehire";

type Request = {
  organizationId: string;
  employeeId: string;
  actorUserId?: string;
  source: "USER" | "SCHEDULED_JOB";
};

type AttemptStatus = "ACTIVATED" | "ALREADY_ACTIVE" | "BUSY" | "BLOCKED" | "RETRY" | "REVIEW_REQUIRED";
const concurrencyCodes = new Set(["P2034", "P2002", "40001", "40P01", "55P03"]);
const retryLimit = 5;

function retryable(error: unknown) {
  if (typeof error !== "object" || !error) return false;
  const info = error as { code?: string; meta?: { code?: string } };
  return concurrencyCodes.has(info.code ?? "") || concurrencyCodes.has(info.meta?.code ?? "");
}

export async function runEmployeeActivation(input: Request): Promise<{ status: AttemptStatus; reasonCode?: string }> {
  const lease = randomUUID();
  const claimedAt = new Date();
  let claimed;
  try {
    claimed = await prisma.$transaction(async (tx) => {
      if (input.source === "USER") {
        if (!input.actorUserId) throw new EmployeeActivationBlock("OPERATOR_AUTHORITY_REQUIRED");
        await requireEmployeeActivationOperator(tx, input.organizationId, input.actorUserId);
      }
      const employee = await tx.hrEmployee.findFirstOrThrow({ where: {
        id: input.employeeId, organizationId: input.organizationId, recruitmentApplicationId: { not: null },
      }, select: { id: true } });
      const row = await tx.hrRecruitmentActivation.upsert({
        where: { employeeId: employee.id }, update: {},
        create: { employeeId: employee.id, organizationId: input.organizationId, source: input.source, idempotencyKey: `employee-activation:${employee.id}` },
      });
      if (row.organizationId !== input.organizationId) throw new EmployeeActivationBlock("ACTIVATION_LINEAGE_MISMATCH", true);
      if (row.employeeActivatedAt) return { status: "ALREADY_ACTIVE" as const };
      const due = input.source === "SCHEDULED_JOB" ? {
        AND: [
          { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: claimedAt } }] },
          { OR: [{ disposition: null }, { disposition: { not: "REVIEW_REQUIRED" } }] },
        ],
      } : {};
      const change = await tx.hrRecruitmentActivation.updateMany({ where: {
        id: row.id, organizationId: input.organizationId, employeeActivatedAt: null, attemptCount: row.attemptCount,
        OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: claimedAt } }], ...due,
      }, data: { leaseId: lease, leaseExpiresAt: new Date(claimedAt.getTime() + 90_000), attemptCount: { increment: 1 } } });
      if (change.count !== 1) return { status: "BUSY" as const };
      if (row.leaseId) await tx.hrRecruitmentActivationAttempt.updateMany({
        where: { employeeId: employee.id, organizationId: input.organizationId, attemptNumber: row.attemptCount, status: "CLAIMED" },
        data: { status: "RETRY", reasonCode: "LEASE_EXPIRED", finishedAt: claimedAt },
      });
      const attempt = await tx.hrRecruitmentActivationAttempt.create({ data: {
        organizationId: input.organizationId, employeeId: employee.id, attemptNumber: row.attemptCount + 1,
        source: input.source, actorUserId: input.actorUserId, status: "CLAIMED", startedAt: claimedAt,
      } });
      return { status: "CLAIMED" as const, id: attempt.id, retries: row.automaticRetries };
    }, { isolationLevel: "Serializable" });
  } catch (error) {
    if (retryable(error)) return { status: "BUSY", reasonCode: "ACTIVATION_CLAIM_CONTENTION" };
    if (error instanceof EmployeeActivationBlock) return { status: "BLOCKED", reasonCode: error.reasonCode };
    throw error;
  }
  if (claimed.status !== "CLAIMED") return { status: claimed.status };

  try {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "HrRecruitmentActivation"
        WHERE "organizationId" = ${input.organizationId} AND "employeeId" = ${input.employeeId} AND "leaseId" = ${lease}
        FOR UPDATE`;
      await activateReadyEmployee(tx, { ...input, leaseId: lease });
      await tx.hrRecruitmentActivationAttempt.update({ where: { id: claimed.id }, data: { status: "ACTIVATED", finishedAt: new Date() } });
    }, { isolationLevel: "Serializable" });
    return { status: "ACTIVATED" };
  } catch (error) {
    const blocked = error instanceof EmployeeActivationBlock;
    const transient = !blocked && retryable(error);
    const automaticRetries = transient ? claimed.retries + 1 : 0;
    const status = transient && automaticRetries < retryLimit ? "RETRY" :
      blocked && !error.reviewRequired ? "BLOCKED" : "REVIEW_REQUIRED";
    const reasonCode = blocked ? error.reasonCode : transient ? "ACTIVATION_TRANSACTION_CONFLICT" : "ACTIVATION_REVIEW_REQUIRED";
    const finishedAt = new Date();
    const nextAttemptAt = status === "REVIEW_REQUIRED" ? null : new Date(finishedAt.getTime() +
      (status === "BLOCKED" ? 15 : Math.min(2 ** automaticRetries, 15)) * 60_000);
    await prisma.$transaction(async (tx) => {
      const change = await tx.hrRecruitmentActivation.updateMany({ where: {
        employeeId: input.employeeId, organizationId: input.organizationId, leaseId: lease, employeeActivatedAt: null,
      }, data: { leaseId: null, leaseExpiresAt: null, automaticRetries, disposition: status, nextAttemptAt } });
      if (change.count === 1) await tx.hrRecruitmentActivationAttempt.update({
        where: { id: claimed.id }, data: { status, reasonCode, finishedAt },
      });
    });
    return { status, reasonCode };
  }
}

export async function dueRecruitmentActivations(now = new Date()) {
  return prisma.$queryRaw<Array<{ id: string; organizationId: string }>>`
    WITH activation_clock AS (SELECT ${now}::timestamptz AT TIME ZONE 'UTC' AS instant)
    SELECT e."id", e."organizationId" FROM "HrEmployee" e
    CROSS JOIN activation_clock clock
    LEFT JOIN "HrRecruitmentActivation" a ON a."employeeId" = e."id" AND a."organizationId" = e."organizationId"
    WHERE e."recruitmentApplicationId" IS NOT NULL AND e."employmentStatus" IN ('PRE_HIRE', 'READY_FOR_START')
      AND e."startDate" <= clock.instant AND a."employeeActivatedAt" IS NULL
      AND NOT EXISTS (SELECT 1 FROM "HrPreHireConversion" c WHERE c."employeeId" = e.id
        AND c."organizationId" = e."organizationId" AND c."lifecycleInstanceId" IS NULL)
      AND (a."nextAttemptAt" IS NULL OR a."nextAttemptAt" <= clock.instant)
      AND (a."leaseExpiresAt" IS NULL OR a."leaseExpiresAt" <= clock.instant)
      AND a."disposition" IS DISTINCT FROM 'REVIEW_REQUIRED'
    ORDER BY COALESCE(a."nextAttemptAt", e."startDate"), e."id"
    LIMIT 25`;
}
