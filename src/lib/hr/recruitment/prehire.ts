import type { Prisma } from "@prisma/client";
import { appendHrAudit } from "../audit";
import { normalizeHrEmail } from "../auth/crypto";
import { enqueueHrEmail } from "../notifications/outbox";
import { hasCompletedAccountSecurity } from "./states";
import { contractualStartReached, employeeDateAnchor, isContractualOffer } from "./employment-start";
import { requireFinalizedRecruitmentConversionAuthority } from "./final-hiring";
import { assertRecruitmentStageAccess } from "./stage-access";
import { hasEmployeeLifecycleAuthority } from "./employee-lifecycle-authority";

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
      applicationId: handover.applicationId, finalHrApprovalId: { not: null } },
  });
  if (!conversion) throw new Error("Use the current primary administrator final review to create the pre-hire.");
  return conversion;
}

export async function requireEmployeeActivationOperator(tx: Client, organizationId: string, actorUserId: string, employeeId: string) {
  if (!(await hasEmployeeLifecycleAuthority(tx, { organizationId, actorUserId, employeeId, permission: "employee.activate" }))) {
    throw new EmployeeActivationBlock("OPERATOR_AUTHORITY_REQUIRED");
  }
}

export class EmployeeActivationBlock extends Error {
  constructor(readonly reasonCode: string, readonly reviewRequired = false) {
    super(reasonCode);
  }
}

/** Persist the readiness transition and scheduler disposition together. This
 * helper must return normally so the caller commits instead of rolling back. */
export async function persistReadyForFutureStart(tx: Client, input: {
  organizationId: string; employeeId: string; actorUserId?: string; source: "USER" | "SCHEDULED_JOB" | "AUTHENTICATION"; now: Date; leaseId: string;
  currentStatus: "PRE_HIRE" | "READY_FOR_START";
}) {
  if (input.currentStatus === "PRE_HIRE") {
    const ready = await tx.hrEmployee.updateMany({ where: { id: input.employeeId, organizationId: input.organizationId, employmentStatus: "PRE_HIRE" }, data: { employmentStatus: "READY_FOR_START" } });
    if (ready.count === 1) await tx.hrEmployeeStatusHistory.create({ data: {
      organizationId: input.organizationId, employeeId: input.employeeId, previousStatus: "PRE_HIRE", newStatus: "READY_FOR_START",
      effectiveAt: input.now, changedById: input.actorUserId ?? null, source: input.source,
      reason: "All account and mailbox readiness requirements are complete; contractual start is in the future",
    } });
    else {
      const current = await tx.hrEmployee.findFirst({ where: { id: input.employeeId, organizationId: input.organizationId }, select: { employmentStatus: true } });
      if (current?.employmentStatus !== "READY_FOR_START") throw new EmployeeActivationBlock("EMPLOYMENT_STATE_CHANGED");
    }
  }
  const scheduled = await tx.hrRecruitmentActivation.updateMany({ where: { employeeId: input.employeeId, organizationId: input.organizationId, leaseId: input.leaseId, employeeActivatedAt: null },
    data: { disposition: "BLOCKED", nextAttemptAt: new Date(input.now.getTime() + 5 * 60_000), leaseId: null, leaseExpiresAt: null, source: input.source } });
  if (scheduled.count !== 1) throw new EmployeeActivationBlock("ACTIVATION_CLAIM_REQUIRED");
  return tx.hrRecruitmentActivation.findUniqueOrThrow({ where: { employeeId: input.employeeId } });
}

export async function activateReadyEmployee(
  tx: Client,
  input: { organizationId: string; employeeId: string; actorUserId?: string; source: "USER" | "SCHEDULED_JOB" | "AUTHENTICATION"; now?: Date; leaseId?: string },
) {
  if (input.source === "USER") {
    if (!input.actorUserId) throw new EmployeeActivationBlock("OPERATOR_AUTHORITY_REQUIRED");
    await requireEmployeeActivationOperator(tx, input.organizationId, input.actorUserId, input.employeeId);
  }
  const actorUserId = input.actorUserId;
  const now = input.now ?? new Date();
  const existing = await tx.hrRecruitmentActivation.findFirst({ where: { employeeId: input.employeeId, organizationId: input.organizationId } });
  if (existing?.employeeActivatedAt) return existing;
  if (!input.leaseId || existing?.leaseId !== input.leaseId || !existing.leaseExpiresAt || existing.leaseExpiresAt <= now) {
    throw new EmployeeActivationBlock("ACTIVATION_CLAIM_REQUIRED");
  }
  const employee = await tx.hrEmployee.findFirstOrThrow({
    where: { id: input.employeeId, organizationId: input.organizationId },
    include: {
      user: { include: { roles: { where: { revokedAt: null }, include: { role: true } } } },
    },
  });
  if (!employee.recruitmentApplicationId) throw new EmployeeActivationBlock("RECRUITMENT_CONVERSION_REQUIRED", true);
  const conversion = await tx.hrPreHireConversion.findUnique({ where: { employeeId: employee.id } });
  if (!conversion?.finalHrApprovalId) {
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
  const dateAnchor = term ? employeeDateAnchor(term) : null;
  if (!term || !isContractualOffer(term) || !dateAnchor || employee.startDate?.getTime() !== dateAnchor.getTime() ||
      employee.hireDate?.getTime() !== dateAnchor.getTime() || employee.workMode !== term.workMode ||
      (term.departmentId && employee.departmentId !== term.departmentId) ||
      (term.jobPositionId && employee.jobPositionId !== term.jobPositionId)) {
    throw new EmployeeActivationBlock("GOVERNED_START_RECONCILIATION_REQUIRED", true);
  }
  const startReached = contractualStartReached(term, now);
  if (!hasCompletedAccountSecurity(employee.user) || !employee.user?.mfaSecretEncrypted) {
    throw new EmployeeActivationBlock("security_setup_incomplete");
  }
  const provisionedUser = employee.user;
  if (!provisionedUser || provisionedUser.organizationId !== input.organizationId || !employee.companyEmail || normalizeHrEmail(employee.companyEmail) !== normalizeHrEmail(provisionedUser.email)) {
    throw new EmployeeActivationBlock("LINKED_COMPANY_ACCOUNT_REQUIRED");
  }
  if (!provisionedUser.emailVerifiedAt) throw new EmployeeActivationBlock("CURRENT_EMAIL_VERIFICATION_REQUIRED");
  if (!employee.mailboxVerifiedAt || employee.mailboxVerifiedEmail !== normalizeHrEmail(employee.companyEmail)) {
    throw new EmployeeActivationBlock("COMPANY_MAILBOX_ACCESS_UNVERIFIED");
  }
  if (employee.companyEmailStatus !== "ACTIVE") throw new EmployeeActivationBlock("COMPANY_EMAIL_NOT_ACTIVE");
  if (!provisionedUser.roles.some(({ role }) => role.organizationId === employee.organizationId && role.key === "EMPLOYEE")) throw new EmployeeActivationBlock("EMPLOYEE_ROLE_REQUIRED");
  if (!["PRE_HIRE", "READY_FOR_START"].includes(employee.employmentStatus)) throw new EmployeeActivationBlock("EMPLOYMENT_STATE_NOT_ELIGIBLE");
  if (!startReached) {
    return persistReadyForFutureStart(tx, { organizationId: input.organizationId, employeeId: employee.id, actorUserId,
      source: input.source, now, leaseId: input.leaseId, currentStatus: employee.employmentStatus as "PRE_HIRE" | "READY_FOR_START" });
  }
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
    recruitmentContext: true,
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
