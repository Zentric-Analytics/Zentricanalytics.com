"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { appendHrAudit } from "@/lib/hr/audit";
import { positionInput } from "@/lib/hr/core/invariants";
import { requirePermission } from "@/lib/hr/permissions/authorize";
import { positionDecisionErrorMessage } from "@/lib/hr/organization/position-action-errors";
import { changePositionState, decidePosition, submitPosition, repairPositionOccupancy } from "@/lib/hr/organization/position-commands";
import { OrganizationInputError, submitOrganizationForm, type OrganizationFormState } from "@/lib/hr/organization/form-result";
import { managementReason, placementFields, recordId } from "@/lib/hr/organization/record-input";
import { assertDepartmentAndTeam, assertPositionPlacement } from "@/lib/hr/organization/position-placement";
import { unexpiredAssignmentAt } from '@/lib/hr/supervisors/scope';

export async function reconcilePositionAction(formData: FormData) {
  const auth = await requirePermission("organization.position.manage_state");
  const input = z.object({ id: z.string().cuid(), expectedVersion: z.coerce.number().int().positive(), reason: z.string().trim().min(3).max(500) }).parse(Object.fromEntries(formData));
  await prisma.$transaction(tx => repairPositionOccupancy(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0] }, { positionId: input.id, expectedVersion: input.expectedVersion, reason: input.reason }), { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/positions");
  revalidatePath("/hr/recruitment", "layout");
}

export type PositionDecisionState = {
  status: "idle" | "error" | "success";
  message?: string;
};

const positionCreateInput = z.intersection(positionInput, z.object(placementFields));
const positionConflicts = { code: "That position code is already in use in your organization." };

export async function createPositionAction(formData: FormData) {
  const auth = await requirePermission("position.manage");
  const input = positionCreateInput.parse(Object.fromEntries(formData));
  const organizationId = auth.user.organizationId;
  await prisma.$transaction(async tx => {
    const effectiveFrom = new Date();
    await assertPositionPlacement(tx, organizationId, effectiveFrom, input);
    const position = await tx.hrPosition.create({ data: { ...input, organizationId, effectiveFrom } });
    await appendHrAudit(tx, { organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrPosition", entityId: position.id, action: "hr.position.created", newValues: input });
  }, { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/positions");
}

export async function createPositionWithStateAction(_previous: OrganizationFormState, data: FormData) {
  return submitOrganizationForm(data, createPositionAction, "Position draft created.", positionConflicts);
}

const positionDecisionInput = z.object({ id: z.string().cuid(), reason: z.string().trim().min(3).max(500) });
export async function submitPositionAction(formData: FormData) {
  const auth = await requirePermission("organization.position.create");
  const input = positionDecisionInput.parse(Object.fromEntries(formData));
  await prisma.$transaction(tx => submitPosition(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0] }, { positionId: input.id, reason: input.reason }), { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/positions");
}

export async function approvePositionAction(formData: FormData) {
  const auth = await requirePermission("organization.position.approve");
  const input = positionDecisionInput.parse(Object.fromEntries(formData));
  await prisma.$transaction(tx => decidePosition(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0] }, { positionId: input.id, approve: true, reason: input.reason }), { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/positions");
}

export async function approvePositionWithStateAction(
  _previousState: PositionDecisionState,
  formData: FormData,
): Promise<PositionDecisionState> {
  try {
    await approvePositionAction(formData);
    return { status: "success", message: "Position approved." };
  } catch (error) {
    return { status: "error", message: positionDecisionErrorMessage(error) };
  }
}

export async function rejectPositionAction(formData: FormData) {
  const auth = await requirePermission("organization.position.approve");
  const input = positionDecisionInput.parse(Object.fromEntries(formData));
  await prisma.$transaction(tx => decidePosition(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0] }, { positionId: input.id, approve: false, reason: input.reason }), { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/positions");
}

export async function rejectPositionWithStateAction(
  _previousState: PositionDecisionState,
  formData: FormData,
): Promise<PositionDecisionState> {
  try {
    await rejectPositionAction(formData);
    return { status: "success", message: "Position rejected." };
  } catch (error) {
    return { status: "error", message: positionDecisionErrorMessage(error) };
  }
}

export async function openPositionAction(formData: FormData) {
  const auth = await requirePermission("organization.position.manage_state");
  const input = positionDecisionInput.parse(Object.fromEntries(formData));
  await prisma.$transaction(tx => changePositionState(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0] }, { positionId: input.id, target: "OPEN", reason: input.reason }), { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/positions");
}

const positionManagementInput = z.object({ id: recordId, reason: managementReason });

export async function archivePositionAction(formData: FormData) {
  const auth = await requirePermission("position.manage");
  const { id, reason } = positionManagementInput.parse(Object.fromEntries(formData));
  const organizationId = auth.user.organizationId;
  await prisma.$transaction(async tx => {
    const position = await tx.hrPosition.findFirst({ where: { id, organizationId } });
    if (!position || position.status === "ARCHIVED") throw new OrganizationInputError("id", "This position is not available to archive.");
    if (await tx.hrEmployeeAssignment.count({ where: { organizationId, positionId: id, ...unexpiredAssignmentAt(new Date()) } })) {
      throw new OrganizationInputError("reason", "End or transfer active assignments before archiving this position.");
    }
    if (!["DRAFT", "REJECTED", "CLOSED", "CANCELLED"].includes(position.lifecycleStatus)) {
      throw new OrganizationInputError("reason", "Only draft, rejected, closed or cancelled positions can be archived.");
    }
    await tx.hrPosition.update({ where: { id }, data: { status: "ARCHIVED", archivedAt: new Date(), version: { increment: 1 } } });
    await appendHrAudit(tx, { organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrPosition", entityId: id, action: "hr.position.archived", previousValues: { status: position.status }, newValues: { status: "ARCHIVED" }, reason });
  }, { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/positions");
}

export async function archivePositionWithStateAction(_previous: OrganizationFormState, data: FormData) {
  return submitOrganizationForm(data, archivePositionAction, "Position archived.");
}

const updatePositionInput = z.intersection(positionInput, positionManagementInput);

export async function updatePositionAction(formData: FormData) {
  const auth = await requirePermission("position.manage");
  const { id, reason, ...input } = updatePositionInput.parse(Object.fromEntries(formData));
  const organizationId = auth.user.organizationId;
  await prisma.$transaction(async tx => {
    const position = await tx.hrPosition.findFirst({ where: { id, organizationId, status: "ACTIVE", lifecycleStatus: "DRAFT" } });
    if (!position) throw new OrganizationInputError("id", "Only active position drafts can be edited.");
    await assertDepartmentAndTeam(tx, organizationId, input);
    const changes = {
      ...input,
      teamId: formData.has("teamId") ? input.teamId ?? null : undefined,
      description: formData.has("description") ? input.description ?? null : undefined,
      salaryBandMinimum: formData.has("salaryBandMinimum") ? input.salaryBandMinimum ?? null : undefined,
      salaryBandMaximum: formData.has("salaryBandMaximum") ? input.salaryBandMaximum ?? null : undefined,
    };
    const range = positionInput.safeParse({ ...input,
      salaryBandMinimum: changes.salaryBandMinimum === undefined ? position.salaryBandMinimum?.toString() : changes.salaryBandMinimum ?? undefined,
      salaryBandMaximum: changes.salaryBandMaximum === undefined ? position.salaryBandMaximum?.toString() : changes.salaryBandMaximum ?? undefined,
    });
    if (!range.success) throw range.error;
    await tx.hrPosition.update({ where: { id }, data: { ...changes, version: { increment: 1 } } });
    await appendHrAudit(tx, { organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrPosition", entityId: id, action: "hr.position.updated", previousValues: { code: position.code, title: position.title, departmentId: position.departmentId, teamId: position.teamId, description: position.description, salaryBandMinimum: position.salaryBandMinimum?.toString(), salaryBandMaximum: position.salaryBandMaximum?.toString(), currency: position.currency }, newValues: changes, reason });
  }, { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/positions");
}

export async function updatePositionWithStateAction(_previous: OrganizationFormState, data: FormData) {
  return submitOrganizationForm(data, updatePositionAction, "Position draft updated.", positionConflicts);
}
