"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { appendHrAudit } from "@/lib/hr/audit";
import { sealHrCredential } from "@/lib/hr/auth/crypto";
import { employeeCreateInput, employeeInput, lastFour } from "@/lib/hr/core/invariants";
import { requirePermission } from "@/lib/hr/permissions/authorize";
import { hasCurrentPrimaryAdminAuthority } from "@/lib/hr/permissions/primary-admin";

export async function createEmployeeAction(formData: FormData) {
  const auth = await requirePermission("employee.create");
  const input = employeeCreateInput.parse(Object.fromEntries(formData));
  if (input.employmentStatus === "TERMINATED") throw new Error("Create the employee first, then use the audited termination workflow.");
  await prisma.$transaction(async (tx) => {
    const year = (input.startDate ?? input.hireDate).getUTCFullYear();
    const sequence = input.employeeNumber ? null : await tx.hrEmployeeNumberSequence.upsert({ where: { organizationId_year: { organizationId: auth.user.organizationId, year } }, update: { lastValue: { increment: 1 } }, create: { organizationId: auth.user.organizationId, year, lastValue: 1 } });
    const employeeNumber = input.employeeNumber ?? `ZA-EMP-${year}-${String(sequence!.lastValue).padStart(4, "0")}`;
    const employee = await tx.hrEmployee.create({ data: { ...input, employeeNumber, organizationId: auth.user.organizationId } });
    await tx.hrEmployeeStatusHistory.create({ data: { organizationId: auth.user.organizationId, employeeId: employee.id, newStatus: employee.employmentStatus, effectiveAt: employee.startDate ?? employee.hireDate ?? new Date(), reason: "Initial employee record creation", changedById: auth.user.id } });
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrEmployee", entityId: employee.id, action: "hr.employee.created", newValues: { ...input, employeeNumber } });
  }, { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/employees");
}

const profileInput = employeeInput.extend({ employeeId: z.string().cuid(), reason: z.string().trim().min(3).max(500) });
const recruitmentProfileInput = profileInput.omit({ hireDate: true, startDate: true, employmentStatus: true, companyEmailStatus: true, workMode: true });
export async function updateEmployeeProfileAction(formData: FormData) {
  const auth = await requirePermission("employee.update");
  const raw = Object.fromEntries(formData);
  const employeeId = z.string().cuid().parse(raw.employeeId);
  await prisma.$transaction(async (tx) => {
    const employee = await tx.hrEmployee.findFirstOrThrow({ where: { id: employeeId, organizationId: auth.user.organizationId } });
    if (employee.recruitmentApplicationId) {
      if (["hireDate", "startDate", "employmentStatus", "companyEmailStatus", "workMode"].some(field => formData.has(field))) {
        throw new Error("Accepted terms, account state and employment status are managed through recruitment and access controls.");
      }
      const { employeeId: _employeeId, reason, ...input } = recruitmentProfileInput.parse(raw);
      if (input.employeeNumber !== employee.employeeNumber) throw new Error("The linked employee identity cannot be renumbered here.");
      if (input.companyEmail && input.companyEmail !== employee.companyEmail) {
        if (employee.userId) throw new Error("The linked company account requires a governed identity change.");
        if (!(await hasCurrentPrimaryAdminAuthority(tx, {
          organizationId: auth.user.organizationId, actorUserId: auth.user.id,
        }, "user.invite"))) {
          throw new Error("Only the primary administrator may assign the company email before an invitation is issued.");
        }
      }
      await tx.hrEmployee.update({ where: { id: employee.id }, data: input });
      await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0],
        entityType: "HrEmployee", entityId: employee.id, action: "hr.employee.profile.updated",
        newValues: { recruitmentIdentityPreserved: true, companyAddressChanged: Boolean(input.companyEmail && input.companyEmail !== employee.companyEmail) }, reason });
      return;
    }
    const { employeeId: _employeeId, reason, ...input } = profileInput.parse(raw);
    if (["TERMINATED", "ARCHIVED"].includes(employee.employmentStatus) || input.employmentStatus === "TERMINATED") {
      throw new Error("Employment end and archived records require the dedicated access controls.");
    }
    await tx.hrEmployee.update({ where: { id: employee.id }, data: input });
    if (employee.employmentStatus !== input.employmentStatus) await tx.hrEmployeeStatusHistory.create({ data: { organizationId: auth.user.organizationId, employeeId: employee.id, previousStatus: employee.employmentStatus, newStatus: input.employmentStatus, effectiveAt: new Date(), reason, changedById: auth.user.id } });
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrEmployee", entityId: employee.id, action: "hr.employee.profile.updated", previousValues: { legalFirstName: employee.legalFirstName, middleName: employee.middleName, lastName: employee.lastName, preferredName: employee.preferredName, companyEmail: employee.companyEmail, personalEmail: employee.personalEmail, phone: employee.phone, hireDate: employee.hireDate, employmentStatus: employee.employmentStatus }, newValues: input, reason });
  }, { isolationLevel: "Serializable" });
  revalidatePath(`/hr/admin/employees/${employeeId}`);
  revalidatePath("/hr/admin/employees");
}

const addressInput = z.object({ employeeId: z.string().cuid(), type: z.enum(["HOME", "MAILING", "EMERGENCY"]), line1: z.string().trim().min(2).max(180), line2: z.string().trim().max(180).optional().transform((value) => value || undefined), city: z.string().trim().min(2).max(100), state: z.string().trim().max(100).optional().transform((value) => value || undefined), postalCode: z.string().trim().max(30).optional().transform((value) => value || undefined), country: z.string().trim().min(2).max(100) });
export async function addEmployeeAddressAction(formData: FormData) {
  const auth = await requirePermission("employee.update");
  const input = addressInput.parse(Object.fromEntries(formData));
  await prisma.hrEmployee.findFirstOrThrow({ where: { id: input.employeeId, organizationId: auth.user.organizationId } });
  await prisma.$transaction(async (tx) => {
    const address = await tx.hrEmployeeAddress.create({ data: { ...input, isPrimary: true } });
    await tx.hrEmployeeAddress.updateMany({ where: { employeeId: input.employeeId, type: input.type, id: { not: address.id } }, data: { isPrimary: false } });
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrEmployeeAddress", entityId: address.id, action: "hr.employee.address.added", newValues: input });
  });
  revalidatePath(`/hr/admin/employees/${input.employeeId}`);
}

const emergencyInput = z.object({ employeeId: z.string().cuid(), fullName: z.string().trim().min(2).max(160), relationship: z.string().trim().min(2).max(80), phone: z.string().trim().min(5).max(40), email: z.string().trim().email().optional().or(z.literal("")).transform((value) => value || undefined) });
export async function addEmergencyContactAction(formData: FormData) {
  const auth = await requirePermission("employee.update");
  const input = emergencyInput.parse(Object.fromEntries(formData));
  await prisma.hrEmployee.findFirstOrThrow({ where: { id: input.employeeId, organizationId: auth.user.organizationId } });
  await prisma.$transaction(async (tx) => {
    const contact = await tx.hrEmergencyContact.create({ data: { ...input, isPrimary: true } });
    await tx.hrEmergencyContact.updateMany({ where: { employeeId: input.employeeId, id: { not: contact.id } }, data: { isPrimary: false } });
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrEmergencyContact", entityId: contact.id, action: "hr.employee.emergency_contact.added", newValues: input });
  });
  revalidatePath(`/hr/admin/employees/${input.employeeId}`);
}

const identifierInput = z.object({ employeeId: z.string().cuid(), type: z.enum(["NATIONAL_ID", "PASSPORT", "TAX_ID", "PENSION_ID", "WORK_PERMIT", "OTHER"]), value: z.string().trim().min(3).max(180), issuingCountry: z.string().trim().max(100).optional().transform((value) => value || undefined), expiresAt: z.coerce.date().optional().or(z.literal("")).transform((value) => value === "" ? undefined : value) });
export async function saveEmployeeIdentifierAction(formData: FormData) {
  const auth = await requirePermission("document.read_sensitive");
  const input = identifierInput.parse(Object.fromEntries(formData));
  await prisma.hrEmployee.findFirstOrThrow({ where: { id: input.employeeId, organizationId: auth.user.organizationId } });
  const encrypted = sealHrCredential(input.value);
  await prisma.$transaction(async (tx) => {
    const identifier = await tx.hrEmployeeIdentifier.upsert({ where: { employeeId_type: { employeeId: input.employeeId, type: input.type } }, update: { valueEncrypted: encrypted, valueLastFour: lastFour(input.value), issuingCountry: input.issuingCountry, expiresAt: input.expiresAt }, create: { employeeId: input.employeeId, type: input.type, valueEncrypted: encrypted, valueLastFour: lastFour(input.value), issuingCountry: input.issuingCountry, expiresAt: input.expiresAt } });
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrEmployeeIdentifier", entityId: identifier.id, action: "hr.employee.identifier.updated", newValues: { employeeId: input.employeeId, type: input.type, value: input.value, issuingCountry: input.issuingCountry, expiresAt: input.expiresAt } });
  });
  revalidatePath(`/hr/admin/employees/${input.employeeId}`);
}

const employmentDecisionInput = z.object({
  employeeId: z.string().cuid(),
  reason: z.string().trim().min(3).max(500),
});

export async function endEmploymentAction(formData: FormData) {
  const auth = await requirePermission("employee.update");
  const { employeeId, reason } = employmentDecisionInput.parse(Object.fromEntries(formData));
  const scope = { organizationId: auth.user.organizationId, actorUserId: auth.user.id };
  await prisma.$transaction(async (tx) => {
    if (!(await hasCurrentPrimaryAdminAuthority(tx, scope, "employee.update")) ||
        !(await hasCurrentPrimaryAdminAuthority(tx, scope, "user.suspend"))) {
      throw new Error("Current primary administrator authority to update employment and revoke access is required.");
    }
    const employee = await tx.hrEmployee.findFirstOrThrow({
      where: { id: employeeId, organizationId: scope.organizationId },
    });
    if (employee.employmentStatus === "TERMINATED") return;
    if (employee.employmentStatus === "ARCHIVED") throw new Error("This employee record is archived.");
    const now = new Date();
    if (employee.userId) {
      await tx.$queryRaw`SELECT id FROM "HrUser" WHERE id = ${employee.userId} AND "organizationId" = ${scope.organizationId} FOR UPDATE`;
      const account = await tx.hrUser.findFirstOrThrow({
        where: { id: employee.userId, organizationId: scope.organizationId },
        include: { roles: { where: { revokedAt: null, role: {
          organizationId: scope.organizationId, key: { in: ["ADMIN", "HR_ADMIN", "AUDITOR"] },
        } }, select: { id: true } } },
      });
      if (account.id === auth.user.id || account.isPrimaryAdmin || (account.status === "ACTIVE" && account.roles.length)) {
        throw new Error("Resolve the linked administrator's access separately before ending employment.");
      }
      if (!account.deletedAt && account.status !== "DELETED") {
        await tx.hrUser.update({ where: { id: account.id }, data: { status: "SUSPENDED" } });
      }
      await tx.hrSession.updateMany({ where: { userId: account.id, revokedAt: null }, data: { revokedAt: now } });
      await tx.hrAccountInvitation.updateMany({ where: { organizationId: scope.organizationId, userId: account.id, status: "ACTIVE" }, data: { status: "REVOKED" } });
      await tx.hrPasswordResetChallenge.updateMany({ where: { userId: account.id, status: "ACTIVE" }, data: { status: "REVOKED" } });
      await tx.hrPasswordResetToken.updateMany({ where: { userId: account.id, status: "ACTIVE" }, data: { status: "REVOKED" } });
    }
    await tx.hrEmployee.update({ where: { id: employee.id }, data: { employmentStatus: "TERMINATED", terminationDate: now } });
    await tx.hrEmployeeStatusHistory.create({ data: { organizationId: scope.organizationId, employeeId,
      previousStatus: employee.employmentStatus, newStatus: "TERMINATED", effectiveAt: now, reason, changedById: auth.user.id } });
    await appendHrAudit(tx, { ...scope, actorRole: auth.roles[0], entityType: "HrEmployee", entityId: employeeId,
      action: "hr.employee.employment_ended", previousValues: { employmentStatus: employee.employmentStatus },
      newValues: { employmentStatus: "TERMINATED", linkedHrAccountRevoked: Boolean(employee.userId) }, reason });
  }, { isolationLevel: "Serializable" });
  revalidatePath(`/hr/admin/employees/${employeeId}`);
  revalidatePath("/hr/admin/employees");
}

export async function archiveEmployeeAction(formData: FormData) {
  const auth = await requirePermission("employee.update");
  const { employeeId, reason } = employmentDecisionInput.parse(Object.fromEntries(formData));
  const scope = { organizationId: auth.user.organizationId, actorUserId: auth.user.id };
  await prisma.$transaction(async (tx) => {
    if (!(await hasCurrentPrimaryAdminAuthority(tx, scope, "employee.update"))) {
      throw new Error("Current primary administrator authority is required.");
    }
    const employee = await tx.hrEmployee.findFirstOrThrow({ where: { id: employeeId, organizationId: scope.organizationId } });
    if (employee.employmentStatus === "ARCHIVED") return;
    if (employee.employmentStatus !== "TERMINATED") throw new Error("End employment before archiving this employee.");
    if (employee.userId) {
      await tx.$queryRaw`SELECT id FROM "HrUser" WHERE id = ${employee.userId} AND "organizationId" = ${scope.organizationId} FOR SHARE`;
      const account = await tx.hrUser.findFirstOrThrow({ where: { id: employee.userId, organizationId: scope.organizationId } });
      if (!["SUSPENDED", "DISABLED", "DELETED"].includes(account.status)) throw new Error("Revoke the linked HR account before archiving.");
    }
    const now = new Date();
    await tx.hrEmployee.update({ where: { id: employee.id }, data: { employmentStatus: "ARCHIVED", archivedAt: now } });
    await tx.hrEmployeeStatusHistory.create({ data: { organizationId: scope.organizationId, employeeId,
      previousStatus: employee.employmentStatus, newStatus: "ARCHIVED", effectiveAt: now, reason, changedById: auth.user.id } });
    await appendHrAudit(tx, { ...scope, actorRole: auth.roles[0], entityType: "HrEmployee", entityId: employeeId,
      action: "hr.employee.archived", previousValues: { employmentStatus: employee.employmentStatus },
      newValues: { employmentStatus: "ARCHIVED" }, reason });
  }, { isolationLevel: "Serializable" });
  revalidatePath(`/hr/admin/employees/${employeeId}`);
  revalidatePath("/hr/admin/employees");
}
