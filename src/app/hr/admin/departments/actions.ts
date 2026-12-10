"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { appendHrAudit } from "@/lib/hr/audit";
import { departmentInput } from "@/lib/hr/core/invariants";
import { requirePermission } from "@/lib/hr/permissions/authorize";
import { OrganizationInputError, submitOrganizationForm, type OrganizationFormState } from "@/lib/hr/organization/form-result";
import { unexpiredAssignmentAt } from '@/lib/hr/supervisors/scope';

export type DepartmentCreateState = {
  status: 'idle' | 'error' | 'success';
  message?: string;
  errors?: Partial<Record<'code' | 'name' | 'description', string>>;
};

export async function createDepartmentWithStateAction(_previous: DepartmentCreateState, formData: FormData): Promise<DepartmentCreateState> {
  // Authentication/authorization errors must retain their normal denial path.
  await requirePermission('department.manage');
  const parsed = departmentInput.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    const messages = { code: 'Use 2-32 letters, numbers, hyphens or underscores.', name: 'Enter a department name between 2 and 120 characters.', description: 'Keep the description within 500 characters.' };
    const errors: DepartmentCreateState['errors'] = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0];
      if (key === 'code' || key === 'name' || key === 'description') errors[key] = messages[key];
    }
    return { status: 'error', message: 'Review the highlighted fields. Your draft has been preserved.', errors };
  }
  try {
    await createDepartmentAction(formData);
    return { status: 'success', message: 'Department created.' };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const target = error.meta?.target;
      if (Array.isArray(target) && target.includes('organizationId') && target.includes('code')) {
        return { status: 'error', message: 'That department code is already in use in your organization. Choose another code.', errors: { code: 'Choose a unique department code.' } };
      }
      if (Array.isArray(target) && target.includes('organizationId') && target.includes('name')) {
        return { status: 'error', message: 'That department name is already in use in your organization.', errors: { name: 'Choose a unique department name.' } };
      }
    }
    // Unexpected persistence or audit failures remain genuine failures, not successes.
    throw error;
  }
}

export async function createDepartmentAction(formData: FormData) {
  const auth = await requirePermission("department.manage");
  const input = departmentInput.parse(Object.fromEntries(formData));
  await prisma.$transaction(async (tx) => {
    const department = await tx.hrDepartment.create({ data: { ...input, organizationId: auth.user.organizationId } });
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrDepartment", entityId: department.id, action: "hr.department.created", newValues: input });
  });
  revalidatePath("/hr/admin/departments");
}

export async function archiveDepartmentAction(formData: FormData) {
  const auth = await requirePermission("department.manage");
  const id = z.string().cuid().parse(formData.get("id"));
  const reason = z.string().trim().min(3).max(500).parse(formData.get("reason"));
  await prisma.$transaction(async (tx) => {
    const department = await tx.hrDepartment.findFirst({ where: { id, organizationId: auth.user.organizationId } });
    if (!department || department.status === "ARCHIVED") throw new OrganizationInputError("id", "This department is unavailable to archive.");
    const activeAssignments = await tx.hrEmployeeAssignment.count({ where: { organizationId: auth.user.organizationId, departmentId: id, ...unexpiredAssignmentAt(new Date()) } });
    if (activeAssignments) throw new OrganizationInputError("reason", "Move or end active employee assignments before archiving this department.");
    await tx.hrDepartment.update({ where: { id }, data: { status: "ARCHIVED", archivedAt: new Date() } });
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrDepartment", entityId: id, action: "hr.department.archived", previousValues: { status: department.status }, newValues: { status: "ARCHIVED" }, reason });
  }, { isolationLevel: 'Serializable' });
  revalidatePath("/hr/admin/departments");
}

const teamInput = z.object({ departmentId: z.string().cuid(), code: z.string().trim().min(2).max(32).regex(/^[A-Za-z0-9_-]+$/).transform((value) => value.toUpperCase()), name: z.string().trim().min(2).max(120), description: z.string().trim().max(500).optional().transform((value) => value || undefined) });
export async function createTeamAction(formData: FormData) {
  const auth = await requirePermission("department.manage");
  const input = teamInput.parse(Object.fromEntries(formData));
  await prisma.$transaction(async (tx) => {
    const department = await tx.hrDepartment.findFirst({ where: { id: input.departmentId, organizationId: auth.user.organizationId, status: "ACTIVE" }, select: { id: true } });
    if (!department) throw new OrganizationInputError("departmentId", "Select an active department in your organization.");
    const team = await tx.hrTeam.create({ data: { ...input, organizationId: auth.user.organizationId } });
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrTeam", entityId: team.id, action: "hr.team.created", newValues: input });
  }, { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/departments");
  revalidatePath("/hr/admin/teams");
}

export async function createTeamWithStateAction(_previous: OrganizationFormState, data: FormData) {
  return submitOrganizationForm(data, createTeamAction, "Team created.", {
    code: "That team code is already in use in this organization.",
    name: "That team name is already in use in the selected department.",
  });
}

export async function archiveTeamAction(formData: FormData) {
  const auth = await requirePermission("department.manage");
  const id = z.string().cuid().parse(formData.get("id"));
  const reason = z.string().trim().min(3).max(500).parse(formData.get("reason"));
  await prisma.$transaction(async (tx) => {
    const team = await tx.hrTeam.findFirst({ where: { id, organizationId: auth.user.organizationId } });
    if (!team || team.status === "ARCHIVED") throw new OrganizationInputError("id", "This team is unavailable to archive.");
    if (await tx.hrEmployeeAssignment.count({ where: { organizationId: auth.user.organizationId, teamId: id, ...unexpiredAssignmentAt(new Date()) } })) throw new OrganizationInputError("reason", "Move active employee assignments before archiving this team.");
    await tx.hrTeam.update({ where: { id }, data: { status: "ARCHIVED", archivedAt: new Date() } });
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrTeam", entityId: id, action: "hr.team.archived", previousValues: { status: team.status }, newValues: { status: "ARCHIVED" }, reason });
  }, { isolationLevel: 'Serializable' });
  revalidatePath("/hr/admin/departments");
  revalidatePath("/hr/admin/teams");
  revalidatePath("/hr/admin/positions");
}

const departmentUpdateInput = z.object({ id: z.string().cuid(), name: z.string().trim().min(2).max(120), description: z.string().trim().max(500).optional().transform((value) => value || undefined), headEmployeeId: z.string().cuid().optional().or(z.literal("")).transform((value) => value || undefined), reason: z.string().trim().min(3).max(500) });
export async function updateDepartmentAction(formData: FormData) {
  const auth = await requirePermission("department.manage");
  const input = departmentUpdateInput.parse(Object.fromEntries(formData));
  const organizationId = auth.user.organizationId;
  const changes = { name: input.name, description: formData.has("description") ? input.description ?? null : undefined, headEmployeeId: input.headEmployeeId ?? null };
  await prisma.$transaction(async tx => {
    const department = await tx.hrDepartment.findFirst({ where: { id: input.id, organizationId, status: "ACTIVE" } });
    if (!department) throw new OrganizationInputError("id", "This department is no longer active.");
    if (input.headEmployeeId) {
      const employee = await tx.hrEmployee.findFirst({ where: { id: input.headEmployeeId, organizationId, employmentStatus: { in: ["ACTIVE", "ON_LEAVE"] } }, select: { id: true } });
      if (!employee) throw new OrganizationInputError("headEmployeeId", "Select an active employee to head this department.");
    }
    await tx.hrDepartment.update({ where: { id: department.id }, data: changes });
    await appendHrAudit(tx, { organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrDepartment", entityId: department.id, action: "hr.department.updated", previousValues: { name: department.name, description: department.description, headEmployeeId: department.headEmployeeId }, newValues: changes, reason: input.reason });
  }, { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/departments");
}

export async function updateDepartmentWithStateAction(_previous: OrganizationFormState, data: FormData) {
  return submitOrganizationForm(data, updateDepartmentAction, "Department updated.", { name: "That department name is already in use in your organization." });
}

export async function archiveDepartmentWithStateAction(_previous: OrganizationFormState, data: FormData) {
  return submitOrganizationForm(data, archiveDepartmentAction, "Department archived.");
}

export async function archiveTeamWithStateAction(_previous: OrganizationFormState, data: FormData) {
  return submitOrganizationForm(data, archiveTeamAction, "Team archived.");
}
