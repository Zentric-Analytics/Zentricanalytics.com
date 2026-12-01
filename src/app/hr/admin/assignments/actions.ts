"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { appendHrAudit } from "@/lib/hr/audit";
import { assignmentInput, wouldCreateSupervisorCycle } from "@/lib/hr/core/invariants";
import { requirePermission } from "@/lib/hr/permissions/authorize";
import { reconcilePositionOccupancy } from "@/lib/hr/organization/position-commands";
import { activeAssignmentAt, unexpiredAssignmentAt } from "@/lib/hr/supervisors/scope";
import { assertPlacementCapacity } from "@/lib/hr/core/placement-capacity";

export async function createEmployeeAssignmentAction(formData: FormData) {
  const auth = await requirePermission("assignment.create");
  const input = assignmentInput.parse(Object.fromEntries(formData));
  const employeeId = await prisma.$transaction(async (tx) => {
    const [employee, department, position] = await Promise.all([
      tx.hrEmployee.findFirstOrThrow({ where: { id: input.employeeId, organizationId: auth.user.organizationId, employmentStatus: { notIn: ["TERMINATED", "ARCHIVED"] } } }),
      tx.hrDepartment.findFirstOrThrow({ where: { id: input.departmentId, organizationId: auth.user.organizationId, status: "ACTIVE" } }),
      tx.hrPosition.findFirstOrThrow({ where: { id: input.positionId, organizationId: auth.user.organizationId, status: "ACTIVE", lifecycleStatus: { in: ["OPEN", "PARTIALLY_FILLED", "FILLED"] } } }),
    ]);
    if (position.departmentId !== department.id) throw new Error("The selected position does not belong to the selected department.");
    if ((position.teamId ?? undefined) !== input.teamId) throw new Error("The selected team must match the position’s team.");
    const current = await tx.hrEmployeeAssignment.findFirst({ where: { organizationId: auth.user.organizationId, employeeId: employee.id, ...unexpiredAssignmentAt(input.effectiveFrom) }, orderBy: { effectiveFrom: "desc" } });
    if (current && current.effectiveFrom >= input.effectiveFrom) throw new Error("The new assignment must begin after the current assignment began.");
    const occupied = await tx.hrEmployeeAssignment.findMany({ where: { organizationId: auth.user.organizationId, positionId: position.id, ...unexpiredAssignmentAt(input.effectiveFrom), ...(current ? { id: { not: current.id } } : {}) }, select: { fte: true, effectiveFrom: true, effectiveTo: true } });
    assertPlacementCapacity({ startsAt: input.effectiveFrom, fte: input.fte, headcountLimit: position.headcountLimit, fullTimeEquivalent: position.fullTimeEquivalent, reservations: occupied });
    if (current) await tx.hrEmployeeAssignment.update({ where: { id: current.id }, data: { effectiveTo: input.effectiveFrom, status: "ENDED", endedAt: new Date(), endedById: auth.user.id } });
    const assignment = await tx.hrEmployeeAssignment.create({ data: { ...input, organizationId: auth.user.organizationId, createdById: auth.user.id, placementSnapshot: { departmentId: department.id, departmentName: department.name, positionId: position.id, positionTitle: position.title } } });
    await reconcilePositionOccupancy(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0] }, position.id);
    if (current && current.positionId !== position.id) await reconcilePositionOccupancy(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0] }, current.positionId);
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrEmployeeAssignment", entityId: assignment.id, action: current ? "hr.employee.transferred" : "hr.employee.assignment.created", previousValues: current ? { assignmentId: current.id, departmentId: current.departmentId, positionId: current.positionId } : undefined, newValues: input, reason: input.reason });
    return employee.id;
  }, { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/assignments");
  revalidatePath(`/hr/admin/employees/${employeeId}`);
}

export async function endEmployeeAssignmentAction(formData: FormData) {
  const auth = await requirePermission("assignment.end");
  const id = z.string().cuid().parse(formData.get("id"));
  const reason = z.string().trim().min(3).max(500).parse(formData.get("reason"));
  const effectiveTo = z.coerce.date().parse(formData.get("effectiveTo"));
  const employeeId = await prisma.$transaction(async (tx) => {
    const now = new Date();
    const assignment = await tx.hrEmployeeAssignment.findFirstOrThrow({ where: { id, organizationId: auth.user.organizationId } });
    if (assignment.status === 'ENDED' && assignment.effectiveTo?.getTime() === effectiveTo.getTime()) return assignment.employeeId;
    if (!['ACTIVE', 'ENDED'].includes(assignment.status) || (assignment.status === 'ENDED' && (!assignment.effectiveTo || assignment.effectiveTo <= now))) throw new Error('Historical assignment changes require reconciliation.');
    if (effectiveTo <= assignment.effectiveFrom) throw new Error("Assignment end must be after its start date.");
    if (assignment.effectiveTo && effectiveTo > assignment.effectiveTo) throw new Error('Cannot extend a previously recorded assignment end. Use the governed transfer process.');
    await tx.hrEmployeeAssignment.update({ where: { id }, data: { effectiveTo, status: "ENDED", endedAt: new Date(), endedById: auth.user.id } });
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrEmployeeAssignment", entityId: id, action: "hr.employee.assignment.ended", previousValues: { status: assignment.status, effectiveTo: assignment.effectiveTo }, newValues: { status: "ENDED", effectiveTo }, reason });
    await reconcilePositionOccupancy(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0] }, assignment.positionId);
    return assignment.employeeId;
  }, { isolationLevel: 'Serializable' });
  revalidatePath("/hr/admin/assignments");
  revalidatePath(`/hr/admin/employees/${employeeId}`);
}

const supervisorInput = z.object({
  supervisorEmployeeId: z.string().cuid(),
  assignedEmployeeId: z.string().cuid(),
  effectiveFrom: z.coerce.date(),
  reason: z.string().trim().min(3).max(500),
});

export async function createSupervisorAssignmentAction(formData: FormData) {
  const auth = await requirePermission("supervisor.assign");
  const input = supervisorInput.parse(Object.fromEntries(formData));
  await prisma.$transaction(async (tx) => {
    const employees = await tx.hrEmployee.findMany({ where: { organizationId: auth.user.organizationId, id: { in: [input.supervisorEmployeeId, input.assignedEmployeeId] }, employmentStatus: { notIn: ["TERMINATED", "ARCHIVED"] } }, select: { id: true } });
    if (employees.length !== 2) throw new Error("Both supervisor and employee must be active records in this organization.");
    const active = await tx.hrSupervisorAssignment.findMany({ where: { organizationId: auth.user.organizationId, assignmentType: "DIRECT_REPORT", ...unexpiredAssignmentAt(input.effectiveFrom) }, select: { id: true, supervisorEmployeeId: true, assignedEmployeeId: true, effectiveFrom: true } });
    if (wouldCreateSupervisorCycle(active, input.supervisorEmployeeId, input.assignedEmployeeId)) throw new Error("This supervisor assignment would create a reporting cycle.");
    const currentAssignments = active.filter((assignment) => assignment.assignedEmployeeId === input.assignedEmployeeId);
    if (currentAssignments.some(assignment => assignment.effectiveFrom >= input.effectiveFrom)) throw new Error("The new supervisor assignment must begin after the current one.");
    const current = currentAssignments[0];

    if (current) await tx.hrSupervisorAssignment.update({ where: { id: current.id }, data: { status: "ENDED", effectiveTo: input.effectiveFrom, endedAt: new Date(), endedByUserId: auth.user.id, endReason: `Reassigned: ${input.reason}` } });
    const assignment = await tx.hrSupervisorAssignment.create({ data: { organizationId: auth.user.organizationId, supervisorEmployeeId: input.supervisorEmployeeId, assignedEmployeeId: input.assignedEmployeeId, assignmentType: "DIRECT_REPORT", effectiveFrom: input.effectiveFrom, capabilities: ["supervisor.read_team", "supervisor.review_assigned"], assignedByUserId: auth.user.id, reason: input.reason } });
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrSupervisorAssignment", entityId: assignment.id, action: current ? "hr.supervisor.reassigned" : "hr.supervisor.assigned", previousValues: current ? { assignmentId: current.id, supervisorEmployeeId: current.supervisorEmployeeId } : undefined, newValues: input, reason: input.reason });
  }, { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/assignments");
}

const scopedSupervisorInput = z.object({
  supervisorEmployeeId: z.string().cuid(),
  assignmentType: z.enum(["DEPARTMENT", "TEAM"]),
  departmentScopeId: z.string().cuid(),
  teamScopeId: z.string().cuid().optional().or(z.literal("")).transform((value) => value || undefined),
  effectiveFrom: z.coerce.date(),
  reason: z.string().trim().min(3).max(500),
}).superRefine((input, context) => {
  if (input.assignmentType === "TEAM" && !input.teamScopeId) context.addIssue({ code: "custom", path: ["teamScopeId"], message: "A team is required for team scope." });
  if (input.assignmentType === "DEPARTMENT" && input.teamScopeId) context.addIssue({ code: "custom", path: ["teamScopeId"], message: "A department scope cannot include a team." });
});

export async function createScopedSupervisorAssignmentAction(formData: FormData) {
  const auth = await requirePermission("supervisor.assign");
  const input = scopedSupervisorInput.parse(Object.fromEntries(formData));
  const [supervisor, department, team] = await Promise.all([
    prisma.hrEmployee.findFirstOrThrow({ where: { id: input.supervisorEmployeeId, organizationId: auth.user.organizationId, employmentStatus: { notIn: ["TERMINATED", "ARCHIVED"] } } }),
    prisma.hrDepartment.findFirstOrThrow({ where: { id: input.departmentScopeId, organizationId: auth.user.organizationId, status: "ACTIVE" } }),
    input.teamScopeId ? prisma.hrTeam.findFirstOrThrow({ where: { id: input.teamScopeId, organizationId: auth.user.organizationId, status: "ACTIVE" } }) : null,
  ]);
  if (team && team.departmentId !== department.id) throw new Error("The selected team does not belong to the selected department.");
  const duplicate = await prisma.hrSupervisorAssignment.findFirst({ where: { organizationId: auth.user.organizationId, supervisorEmployeeId: supervisor.id, assignmentType: input.assignmentType, departmentScopeId: department.id, teamScopeId: team?.id ?? null, status: "ACTIVE", OR: [{ effectiveTo: null }, { effectiveTo: { gt: input.effectiveFrom } }] } });
  if (duplicate) throw new Error("An overlapping supervisor scope already exists.");
  await prisma.$transaction(async (tx) => {
    const assignment = await tx.hrSupervisorAssignment.create({ data: { organizationId: auth.user.organizationId, supervisorEmployeeId: supervisor.id, assignmentType: input.assignmentType, departmentScopeId: department.id, teamScopeId: team?.id, effectiveFrom: input.effectiveFrom, capabilities: ["supervisor.read_team", "supervisor.review_assigned"], assignedByUserId: auth.user.id, reason: input.reason } });
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrSupervisorAssignment", entityId: assignment.id, action: "hr.supervisor.scope.assigned", newValues: input, reason: input.reason });
  });
  revalidatePath("/hr/admin/assignments");
}

export async function endSupervisorAssignmentAction(formData: FormData) {
  const auth = await requirePermission("supervisor.revoke");
  const id = z.string().cuid().parse(formData.get("id"));
  const reason = z.string().trim().min(3).max(500).parse(formData.get("reason"));
  await prisma.$transaction(async (tx) => {
    const effectiveTo = new Date();
    const assignment = await tx.hrSupervisorAssignment.findFirst({ where: { id, organizationId: auth.user.organizationId, ...activeAssignmentAt(effectiveTo) } });
    if (!assignment) throw new Error("This supervisor assignment has no current authority to revoke; reload its schedule.");
    await tx.hrSupervisorAssignment.update({ where: { id }, data: { status: "ENDED", effectiveTo, endedAt: effectiveTo, endedByUserId: auth.user.id, endReason: reason } });
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrSupervisorAssignment", entityId: id, action: "hr.supervisor.assignment.ended", previousValues: { status: assignment.status, effectiveTo: assignment.effectiveTo }, newValues: { status: "ENDED", effectiveTo }, reason });
  }, { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/assignments");
}
