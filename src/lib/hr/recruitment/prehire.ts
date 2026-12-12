import type { Prisma } from "@prisma/client";
import { appendHrAudit } from "../audit";
import { normalizeHrEmail } from "../auth/crypto";
import { enqueueHrEmail } from "../notifications/outbox";
import { evaluateActivationReadiness, hasCompletedAccountSecurity } from "./states";
import { verifiedEmployeeMailbox } from "./mailbox-proof";
import { contractualStartReached, hasGovernedEmploymentStart, isContractualOffer } from "./employment-start";
import { requireFinalizedRecruitmentConversionAuthority } from "./final-hiring";
import { lockHrAccountEligibility } from "./hr-authority-lock";
import { assertRecruitmentStageAccess } from "./stage-access";

type Client = Prisma.TransactionClient;

export async function convertApprovedHandoverToPreHire(
  tx: Client,
  input: {
    organizationId: string;
    handoverId: string;
    actorUserId: string;
    actorRole?: string;
    idempotencyKey: string;
  },
) {
  const handover = await tx.hrRecruitmentHandover.findFirstOrThrow({
    where: { id: input.handoverId, organizationId: input.organizationId },
    select: { applicationId: true },
  });
  await assertRecruitmentStageAccess(tx, { ...input, applicationId: handover.applicationId, stage: 8 });
  const conversion = await tx.hrPreHireConversion.findFirst({
    where: { organizationId: input.organizationId, handoverId: input.handoverId,
      applicationId: handover.applicationId, companyApprovalId: { not: null }, finalHrApprovalId: { not: null } },
  });
  if (!conversion) throw new Error("Use current final HR review and independent company approval to create a pre-hire.");
  return conversion;
}

export async function requireEmployeeActivationOperator(tx: Client, organizationId: string, actorUserId: string) {
  await lockHrAccountEligibility(tx, organizationId, actorUserId);
  const current = await tx.hrUserRole.findFirst({ where: {
    userId: actorUserId, revokedAt: null, user: { organizationId, status: "ACTIVE" },
    role: { organizationId, permissions: { some: { permission: { organizationId, key: "employee.activate" } } } },
  }, select: { id: true } });
  if (!current) throw new EmployeeActivationBlock("OPERATOR_AUTHORITY_REQUIRED");
}

export class EmployeeActivationBlock extends Error {
  constructor(readonly reasonCode: string, readonly reviewRequired = false) {
    super(reasonCode);
  }
}

export async function activateReadyEmployee(
  tx: Client,
  input: { organizationId: string; employeeId: string; actorUserId?: string; source: "USER" | "SCHEDULED_JOB"; now?: Date; leaseId?: string },
) {
  if (input.source === "USER") {
    if (!input.actorUserId) throw new EmployeeActivationBlock("OPERATOR_AUTHORITY_REQUIRED");
    await requireEmployeeActivationOperator(tx, input.organizationId, input.actorUserId);
  }
  const actorUserId = input.source === "USER" ? input.actorUserId : undefined;
  const now = input.now ?? new Date();
  const existing = await tx.hrRecruitmentActivation.findFirst({ where: { employeeId: input.employeeId, organizationId: input.organizationId } });
  if (existing?.employeeActivatedAt) return existing;
  if (!input.leaseId || existing?.leaseId !== input.leaseId || !existing.leaseExpiresAt || existing.leaseExpiresAt <= now) {
    throw new EmployeeActivationBlock("ACTIVATION_CLAIM_REQUIRED");
  }
  const employee = await tx.hrEmployee.findFirstOrThrow({
    where: { id: input.employeeId, organizationId: input.organizationId },
    include: {
      employmentAssignments: { where: { organizationId: input.organizationId, status: "ACTIVE",
        effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }], endedAt: null } },
      lifecycleInstances: { where: { type: "ONBOARDING", status: { in: ["ACTIVE", "COMPLETED"] } }, include: { tasks: true } },
      user: { include: { roles: { where: { revokedAt: null }, include: { role: true } } } },
    },
  });
  if (!employee.recruitmentApplicationId) throw new EmployeeActivationBlock("RECRUITMENT_CONVERSION_REQUIRED", true);
  const conversion = await tx.hrPreHireConversion.findUnique({ where: { employeeId: employee.id } });
  if (!conversion?.companyApprovalId || !conversion.finalHrApprovalId) {
    throw new EmployeeActivationBlock("FINAL_HIRING_RECONCILIATION_REQUIRED", true);
  }
  await requireFinalizedRecruitmentConversionAuthority(tx, {
    organizationId: input.organizationId, applicationId: employee.recruitmentApplicationId, employeeId: employee.id,
  });
  const offer = await tx.hrRecruitmentOffer.findFirstOrThrow({
    where: { organizationId: input.organizationId, applicationId: employee.recruitmentApplicationId, status: "ACCEPTED" },
    include: { acceptedVersion: true },
  });
  const term = offer.acceptedVersion;
  if (term && isContractualOffer(term)) {
    // No scheduled behavior is inferred from a contractual date. An authorized
    // operator may act once the accepted date or exact instant has arrived.
    if (input.source !== "USER") throw new EmployeeActivationBlock("MANUAL_ACTIVATION_REQUIRED", true);
    if (!contractualStartReached(term, now)) throw new EmployeeActivationBlock("start_date_not_reached");
    if (!hasCompletedAccountSecurity(employee.user) || !employee.user?.mfaSecretEncrypted) {
      throw new EmployeeActivationBlock("security_setup_incomplete");
    }
  } else {
    if (!term || !hasGovernedEmploymentStart(term) || employee.startDate?.getTime() !== term.startDate.getTime()) {
      throw new EmployeeActivationBlock("GOVERNED_START_RECONCILIATION_REQUIRED", true);
    }
    if (input.source === "SCHEDULED_JOB" && term.startLateMode === "MANUAL_REVIEW" &&
        now.getTime() - term.startDate.getTime() > term.startGraceMinutes! * 60_000) {
      throw new EmployeeActivationBlock("LATE_START_MANUAL_REVIEW_REQUIRED", true);
    }
    const onboarding = employee.lifecycleInstances.find(instance => instance.id === conversion?.lifecycleInstanceId);
    const requiredTasksComplete = Boolean(onboarding?.tasks.filter((task) => task.required).every((task) => task.status === "COMPLETED"));
    const readiness = evaluateActivationReadiness({
      finalHrApprovalComplete: Boolean(conversion && conversion.organizationId === input.organizationId && conversion.applicationId === employee.recruitmentApplicationId) && Boolean(employee.recruitmentApplicationId && await tx.hiringStage.findFirst({ where: { applicationId: employee.recruitmentApplicationId, stageOrder: 8, status: "Approved" } })),
      blockingRequirementsComplete: requiredTasksComplete,
      startDate: term.startDate,
      now,
      securitySetupComplete: hasCompletedAccountSecurity(employee.user) && Boolean(employee.user?.mfaSecretEncrypted),
      activeAssignmentExists: employee.employmentAssignments.some(assignment =>
        assignment.isPrimary && assignment.positionId === term.positionId && assignment.departmentId === term.departmentId &&
        assignment.legalEntityId === term.legalEntityId && assignment.locationId === term.startWorksiteId),
      cancelledOrOnHold: ["CANCELLED", "ON_HOLD"].includes(employee.employmentStatus),
    });
    if (!readiness.ready) throw new EmployeeActivationBlock(readiness.blockers.join(","));
  }
  const provisionedUser = employee.user;
  if (!provisionedUser || provisionedUser.organizationId !== input.organizationId || !employee.companyEmail || normalizeHrEmail(employee.companyEmail) !== normalizeHrEmail(provisionedUser.email)) {
    throw new EmployeeActivationBlock("LINKED_COMPANY_ACCOUNT_REQUIRED");
  }
  if (!(await verifiedEmployeeMailbox(tx, employee, now))) throw new EmployeeActivationBlock("CURRENT_MAILBOX_PROOF_REQUIRED");
  if (!provisionedUser.roles.some(({ role }) => role.organizationId === employee.organizationId && role.key === "EMPLOYEE")) throw new EmployeeActivationBlock("EMPLOYEE_ROLE_REQUIRED");
  if (!["PRE_HIRE", "READY_FOR_START"].includes(employee.employmentStatus)) throw new EmployeeActivationBlock("EMPLOYMENT_STATE_NOT_ELIGIBLE");
  // Compare-and-set plus the caller's transaction prevents concurrent activation
  // from creating duplicate transitions, emails or audit events.
  const updated = await tx.hrEmployee.updateMany({
    where: { id: employee.id, organizationId: input.organizationId, employmentStatus: employee.employmentStatus },
    data: { employmentStatus: "ACTIVE" },
  });
  if (updated.count !== 1) throw new EmployeeActivationBlock("EMPLOYMENT_STATE_CHANGED");
  const reason = `Activation readiness passed via ${input.source}`;
  await tx.hrEmployeeStatusHistory.create({ data: {
    organizationId: input.organizationId, employeeId: employee.id,
    previousStatus: employee.employmentStatus, newStatus: "ACTIVE", effectiveAt: now,
    changedById: actorUserId ?? null, source: input.source, reason,
  } });
  const userActivated = Boolean(provisionedUser.passwordHash && provisionedUser.mfaEnabled);
  await enqueueHrEmail(tx, {
    organizationId: input.organizationId,
    recipient: provisionedUser.email,
    template: "hr-employee-activated",
    subject: "Your employee record is active",
    payload: { employeeId: employee.id, recipientName: `${employee.preferredName ?? employee.legalFirstName} ${employee.lastName}`, href: userActivated ? "/hr/employee" : "/hr/login" },
    idempotencyKey: `employee-activated:${employee.id}`,
  });
  const activation = await tx.hrRecruitmentActivation.upsert({
    where: { employeeId: employee.id },
    update: { employeeActivatedAt: now, userActivatedAt: userActivated ? now : null, activatedById: actorUserId, source: input.source,
      disposition: "ACTIVATED", leaseId: null, leaseExpiresAt: null, nextAttemptAt: null },
    create: {
      organizationId: input.organizationId,
      employeeId: employee.id,
      employeeActivatedAt: now,
      userActivatedAt: userActivated ? now : null,
      activatedById: actorUserId,
      source: input.source,
      idempotencyKey: `employee-activation:${employee.id}`,
    },
  });
  await appendHrAudit(tx, {
    organizationId: input.organizationId,
    actorUserId,
    entityType: "HrEmployee",
    entityId: employee.id,
    action: "hr.recruitment.employee.activated",
    previousValues: { employmentStatus: employee.employmentStatus },
    newValues: { employmentStatus: "ACTIVE", userProvisioned: true, userActivated },
    reason,
  });
  return activation;
}
