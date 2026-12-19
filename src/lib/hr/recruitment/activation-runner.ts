import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { activateReadyEmployee, EmployeeActivationBlock, requireEmployeeActivationOperator } from "./prehire";

type Request = {
  organizationId: string;
  employeeId: string;
  actorUserId?: string;
  source: "USER" | "SCHEDULED_JOB" | "AUTHENTICATION";
};

type AttemptStatus = "ACTIVATED" | "ALREADY_ACTIVE" | "BUSY" | "BLOCKED" | "RETRY" | "REVIEW_REQUIRED";
const concurrencyCodes = new Set(["P2034", "P2002", "P1001", "P1002", "P1008", "P1017", "P2024", "40001", "40P01", "55P03", "08000", "08003", "08006", "57P01"]);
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
  let waitingForStart = false;
  try {
    claimed = await prisma.$transaction(async (tx) => {
      if (input.source === "USER") {
        if (!input.actorUserId) throw new EmployeeActivationBlock("OPERATOR_AUTHORITY_REQUIRED");
        await requireEmployeeActivationOperator(tx, input.organizationId, input.actorUserId, input.employeeId);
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
      const activation = await activateReadyEmployee(tx, { ...input, leaseId: lease });
      if (activation.disposition === "BLOCKED" && !activation.employeeActivatedAt) {
        waitingForStart = true;
        await tx.hrRecruitmentActivationAttempt.update({ where: { id: claimed.id }, data: { status: "BLOCKED", reasonCode: "START_DATE_NOT_REACHED", finishedAt: new Date() } });
        return;
      }
      await tx.hrRecruitmentActivationAttempt.update({ where: { id: claimed.id }, data: { status: "ACTIVATED", finishedAt: new Date() } });
    }, { isolationLevel: "Serializable" });
    return waitingForStart ? { status: "BLOCKED", reasonCode: "START_DATE_NOT_REACHED" } : { status: "ACTIVATED" };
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

/** Authentication only triggers the same guarded readiness transaction used by
 * the scheduler. Failures remain recorded/retryable and never block sign-in. */
export async function evaluateOwnEmployeeActivation(organizationId: string, userId: string) {
  try {
    const employee = await prisma.hrEmployee.findFirst({ where: { organizationId, userId, recruitmentApplicationId: { not: null } }, select: { id: true } });
    if (!employee) return { status: "BLOCKED" as const, reasonCode: "RECRUITMENT_CONVERSION_REQUIRED" };
    return await runEmployeeActivation({ organizationId, employeeId: employee.id, actorUserId: userId, source: "AUTHENTICATION" });
  } catch {
    return { status: "RETRY" as const, reasonCode: "ACTIVATION_INFRASTRUCTURE_UNAVAILABLE" };
  }
}

/** Called by the existing five-minute HR outbox cron. Selection is bounded;
 * transactional readiness and exact workplace-local start checks happen per row. */
export async function dueRecruitmentActivations(now = new Date()) {
  return prisma.$queryRaw<Array<{ id: string; organizationId: string }>>`
    SELECT e."id", e."organizationId"
    FROM "HrEmployee" e
    JOIN "HrPreHireConversion" c ON c."employeeId" = e."id" AND c."organizationId" = e."organizationId"
      AND c."finalHrApprovalId" IS NOT NULL
    JOIN "JobApplication" a ON a."id" = e."recruitmentApplicationId" AND a."organizationId" = e."organizationId"
      AND a."status" = 'Hired' AND a."deletedAt" IS NULL
    JOIN "HiringStage" hs ON hs."applicationId" = a."id" AND hs."stageOrder" = 8 AND hs."status" = 'Approved'
    JOIN "HrRecruitmentOffer" o ON o."applicationId" = a."id" AND o."organizationId" = e."organizationId" AND o."status" = 'ACCEPTED'
    JOIN "HrRecruitmentOfferVersion" v ON v."id" = o."acceptedVersionId" AND v."organizationId" = o."organizationId"
    LEFT JOIN "HrRecruitmentActivation" x ON x."employeeId" = e."id" AND x."organizationId" = e."organizationId"
    WHERE e."recruitmentApplicationId" IS NOT NULL AND e."employmentStatus" IN ('PRE_HIRE', 'READY_FOR_START')
      AND x."employeeActivatedAt" IS NULL
      AND (x."nextAttemptAt" IS NULL OR x."nextAttemptAt" <= ${now})
      AND (x."leaseExpiresAt" IS NULL OR x."leaseExpiresAt" <= ${now})
      AND x."disposition" IS DISTINCT FROM 'REVIEW_REQUIRED'
      AND ((v."startKind" = 'DATE_ONLY' AND v."startLocalDate" IS NOT NULL)
        OR (v."startKind" = 'DATE_TIME' AND v."startDate" IS NOT NULL))
    ORDER BY COALESCE(x."nextAttemptAt", e."createdAt"), e."id"
    LIMIT 25`;
}
