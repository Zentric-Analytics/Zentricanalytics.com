import { assertStoredPlacementCapacity } from "@/lib/hr/core/placement-capacity";
import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { appendHrAudit } from "../audit";
import { normalizeHrEmail } from "../auth/crypto";
import { dueDate } from "../lifecycle/definitions";
import { enqueueHrEmail } from "../notifications/outbox";
import { reconcilePositionOccupancy } from "../organization/position-commands";
import { evaluateActivationReadiness, hasCompletedAccountSecurity } from "./states";
import { evaluateHandoverEligibility } from "./handover";
import { reconcileRecruitmentEmployment } from "./employment-handover";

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
  const previous = await tx.hrPreHireConversion.findFirst({
    where: { handoverId: input.handoverId, organizationId: input.organizationId },
  });
  if (previous) return previous;
  const eligibility = await evaluateHandoverEligibility(tx, input.organizationId, input.handoverId);
  if (!eligibility.eligible) throw new Error(`Pre-hire conversion is blocked: ${eligibility.blockers.join(", ")}.`);

  const handover = await tx.hrRecruitmentHandover.findFirstOrThrow({
    where: { id: input.handoverId, organizationId: input.organizationId, status: "APPROVED" },
    include: {
      offerAcceptance: { include: { offer: { include: { acceptedVersion: true } } } },
    },
  });
  const application = await tx.jobApplication.findFirstOrThrow({
    where: { id: handover.applicationId, organizationId: input.organizationId },
    include: { applicant: true },
  });
  const offerVersion = handover.offerAcceptance.offer.acceptedVersion;
  if (!offerVersion?.positionId) throw new Error("The accepted offer must identify an approved position.");
  const linkedEmployee = await tx.hrEmployee.findUnique({ where: { recruitmentApplicationId: application.id } });
  if (linkedEmployee) {
    if (linkedEmployee.organizationId !== input.organizationId || linkedEmployee.employmentStatus !== "DRAFT") {
      throw new Error("The existing employee is not an eligible recruitment draft.");
    }
    await reconcileRecruitmentEmployment(tx, { ...input, applicationId: application.id });
  }
  const [position, template] = await Promise.all([
    tx.hrPosition.findFirstOrThrow({
      where: {
        id: offerVersion.positionId,
        organizationId: input.organizationId,
        departmentId: offerVersion.departmentId,
        status: "ACTIVE",
        lifecycleStatus: { in: linkedEmployee ? ["OPEN", "PARTIALLY_FILLED", "FILLED"] : ["OPEN", "PARTIALLY_FILLED"] },
      },
    }),
    tx.hrLifecycleTemplate.findFirst({
      where: { organizationId: input.organizationId, type: "ONBOARDING", active: true },
      include: { tasks: { orderBy: { sortOrder: "asc" } } },
      orderBy: [{ version: "desc" }, { createdAt: "desc" }],
    }),
  ]);
  if (!template) throw new Error("No active onboarding template matches this organization.");
  const startDate = offerVersion.startDate;
  const year = startDate.getUTCFullYear();
  const sequence = linkedEmployee ? null : await tx.hrEmployeeNumberSequence.upsert({
    where: { organizationId_year: { organizationId: input.organizationId, year } },
    update: { lastValue: { increment: 1 } },
    create: { organizationId: input.organizationId, year, lastValue: 1 },
  });
  const employeeNumber = linkedEmployee?.employeeNumber ?? `EMP-${year}-${String(sequence!.lastValue).padStart(6, "0")}`;
  const employee = linkedEmployee ? await tx.hrEmployee.update({ where: { id: linkedEmployee.id }, data: { employmentStatus: "PRE_HIRE" } }) : await tx.hrEmployee.create({
    data: {
      organizationId: input.organizationId,
      recruitmentApplicationId: application.id,
      employeeNumber,
      legalFirstName: application.applicant.firstName ?? application.applicant.fullName.split(" ")[0],
      middleName: application.applicant.middleInitial,
      lastName: application.applicant.lastName ?? application.applicant.fullName.split(" ").slice(1).join(" "),
      personalEmail: application.applicant.email,
      phone: application.applicant.phone,
      employmentStatus: "PRE_HIRE",
      hireDate: startDate,
      startDate,
      workMode: offerVersion.workMode as "ONSITE" | "HYBRID" | "REMOTE",
    },
  });
  await tx.hrEmployeeStatusHistory.create({
    data: {
      organizationId: input.organizationId,
      employeeId: employee.id,
      previousStatus: linkedEmployee ? "DRAFT" : undefined,
      newStatus: "PRE_HIRE",
      effectiveAt: new Date(),
      reason: "Approved recruitment handover converted to pre-hire",
      changedById: input.actorUserId,
    },
  });
  if (!linkedEmployee) await assertStoredPlacementCapacity(tx, { organizationId: input.organizationId, position, startsAt: startDate, fte: 1 });
  if (!linkedEmployee) await tx.hrEmployeeAssignment.create({
    data: {
      organizationId: input.organizationId,
      employeeId: employee.id,
      departmentId: offerVersion.departmentId,
      teamId: position.teamId,
      positionId: position.id,
      employmentType: offerVersion.employmentType as "FULL_TIME" | "PART_TIME" | "CONTRACT" | "INTERN" | "TEMPORARY",
      location: offerVersion.location,
      effectiveFrom: startDate,
      status: "ACTIVE",
      reason: "Accepted recruitment offer",
      createdById: input.actorUserId,
      legalEntityId: offerVersion.legalEntityId,
      fte: 1,
    },
  });
  await reconcilePositionOccupancy(tx, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
  }, position.id);
  const lifecycle = await tx.hrLifecycleInstance.create({
    data: {
      organizationId: input.organizationId,
      templateId: template.id,
      employeeId: employee.id,
      type: "ONBOARDING",
      status: "ACTIVE",
      effectiveDate: startDate,
      startedAt: new Date(),
      reason: "Recruitment pre-hire onboarding",
      createdById: input.actorUserId,
      tasks: {
        create: template.tasks.map((task) => ({
          organizationId: input.organizationId,
          templateTaskKey: task.key,
          title: task.title,
          description: task.description,
          ownerType: task.ownerType,
          dueAt: dueDate(startDate, task.dueOffsetDays),
          required: task.required,
          instructions: task.instructions,
          predecessorKeys: task.predecessorKeys,
          status: task.predecessorKeys.length ? "BLOCKED" : "PENDING",
        })),
      },
    },
  });
  await enqueueHrEmail(tx, {
    organizationId: input.organizationId,
    recipient: application.applicant.email,
    template: "hr-recruitment-onboarding-prepared",
    subject: "HR has prepared your onboarding record",
    payload: { lifecycleInstanceId: lifecycle.id, recipientName: application.applicant.fullName, href: `/track?applicationId=${encodeURIComponent(application.applicationId)}&email=${encodeURIComponent(application.applicant.email)}` },
    idempotencyKey: `recruitment-onboarding-started:${lifecycle.id}`,
  });
  await tx.hrCandidateEmployeeLink.create({
    data: {
      organizationId: input.organizationId,
      applicantId: application.applicantId,
      applicationId: application.id,
      employeeId: employee.id,
    },
  });
  const conversion = await tx.hrPreHireConversion.create({
    data: {
      organizationId: input.organizationId,
      handoverId: handover.id,
      applicantId: application.applicantId,
      applicationId: application.id,
      employeeId: employee.id,
      lifecycleInstanceId: lifecycle.id,
      idempotencyKey: input.idempotencyKey,
      convertedById: input.actorUserId,
    },
  });
  await tx.hrRecruitmentHandover.update({ where: { id: handover.id }, data: { status: "CONVERTED_TO_PRE_HIRE", version: { increment: 1 } } });
  await tx.jobApplication.update({ where: { id: application.id }, data: { recruitmentStatus: "TRANSFERRED_TO_HR", version: { increment: 1 } } });
  await appendHrAudit(tx, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    entityType: "HrPreHireConversion",
    entityId: conversion.id,
    action: "hr.recruitment.prehire.converted",
    newValues: { employeeId: employee.id, lifecycleInstanceId: lifecycle.id, employeeNumber },
    reason: "Approved handover converted atomically",
    correlationId: crypto.randomUUID(),
  });
  return conversion;
}

export async function activateReadyEmployee(
  tx: Client,
  input: { organizationId: string; employeeId: string; actorUserId?: string; source: "USER" | "SCHEDULED_JOB"; now?: Date },
) {
  const existing = await tx.hrRecruitmentActivation.findFirst({ where: { employeeId: input.employeeId, organizationId: input.organizationId } });
  if (existing?.employeeActivatedAt) return existing;
  if (input.source === "USER" && !input.actorUserId) throw new Error("Manual activation requires an actor.");
  const actorUserId = input.source === "USER" ? input.actorUserId : undefined;
  const now = input.now ?? new Date();
  const employee = await tx.hrEmployee.findFirstOrThrow({
    where: { id: input.employeeId, organizationId: input.organizationId },
    include: {
      employmentAssignments: { where: { status: "ACTIVE" } },
      lifecycleInstances: { where: { type: "ONBOARDING", status: { in: ["ACTIVE", "COMPLETED"] } }, include: { tasks: true } },
      user: { include: { roles: { where: { revokedAt: null }, include: { role: true } } } },
    },
  });
  const conversion = await tx.hrPreHireConversion.findUnique({ where: { employeeId: employee.id } });
  const onboarding = employee.lifecycleInstances.find(instance => instance.id === conversion?.lifecycleInstanceId);
  const requiredTasksComplete = Boolean(onboarding?.tasks.filter((task) => task.required).every((task) => task.status === "COMPLETED"));
  const readiness = evaluateActivationReadiness({
    finalHrApprovalComplete: Boolean(conversion && conversion.organizationId === input.organizationId && conversion.applicationId === employee.recruitmentApplicationId) && Boolean(employee.recruitmentApplicationId && await tx.hiringStage.findFirst({ where: { applicationId: employee.recruitmentApplicationId, stageOrder: 8, status: "Approved" } })),
    blockingRequirementsComplete: requiredTasksComplete,
    startDate: employee.startDate ?? new Date(8640000000000000),
    now,
    securitySetupComplete: hasCompletedAccountSecurity(employee.user),
    activeAssignmentExists: employee.employmentAssignments.length > 0,
    cancelledOrOnHold: ["CANCELLED", "ON_HOLD"].includes(employee.employmentStatus),
  });
  if (!readiness.ready) throw new Error(`Employee activation is blocked: ${readiness.blockers.join(", ")}.`);
  const provisionedUser = employee.user;
  if (!provisionedUser || provisionedUser.organizationId !== input.organizationId || !employee.companyEmail || normalizeHrEmail(employee.companyEmail) !== normalizeHrEmail(provisionedUser.email)) {
    throw new Error("Employee activation requires the linked company-email HRMS account. Complete the employee-record invitation flow first.");
  }
  if (!provisionedUser.roles.some(({ role }) => role.key === "EMPLOYEE")) throw new Error("The linked account must have an active employee role.");
  if (!["PRE_HIRE", "READY_FOR_START"].includes(employee.employmentStatus)) throw new Error("Employee is not eligible for pre-hire activation.");
  // Compare-and-set plus the caller's transaction prevents concurrent activation
  // from creating duplicate transitions, emails or audit events.
  const updated = await tx.hrEmployee.updateMany({
    where: { id: employee.id, organizationId: input.organizationId, employmentStatus: employee.employmentStatus },
    data: { employmentStatus: "ACTIVE" },
  });
  if (updated.count !== 1) throw new Error("Employee state changed; retry activation after rechecking readiness.");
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
    update: { employeeActivatedAt: now, userActivatedAt: userActivated ? now : null, activatedById: actorUserId, source: input.source },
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
