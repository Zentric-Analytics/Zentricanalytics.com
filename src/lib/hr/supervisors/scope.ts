import type { Prisma, PrismaClient } from "@prisma/client";

type SupervisorClient = PrismaClient | Prisma.TransactionClient;

export function unexpiredAssignmentAt(now: Date) {
  // Scheduled replacement closes the prior row now but its authority continues
  // until effectiveTo. An ENDED row without a future boundary is never active.
  return { OR: [
    { status: "ACTIVE" as const, effectiveTo: null },
    { status: { in: ["ACTIVE" as const, "ENDED" as const] }, effectiveTo: { gt: now } },
  ] };
}

export function activeAssignmentAt(now: Date) {
  return { effectiveFrom: { lte: now }, ...unexpiredAssignmentAt(now) };
}

export function activeDirectReportWhere(organizationId: string, now: Date): Prisma.HrSupervisorAssignmentWhereInput {
  return {
    organizationId,
    assignmentType: "DIRECT_REPORT",
    assignedEmployee: { organizationId },
    supervisorEmployee: { organizationId },
    ...activeAssignmentAt(now),
  };
}

const placementOrder: Prisma.HrEmployeeAssignmentOrderByWithRelationInput[] = [
  { isPrimary: "desc" }, { effectiveFrom: "desc" }, { id: "desc" },
];

function currentPlacementWhere(organizationId: string, now: Date): Prisma.HrEmployeeAssignmentWhereInput {
  return {
    organizationId,
    ...activeAssignmentAt(now),
    department: { organizationId },
    AND: [{ OR: [{ teamId: null }, { team: { organizationId } }] }],
  };
}

export async function supervisedEmployeeIds(client: SupervisorClient, input: { organizationId: string; supervisorEmployeeId: string; now?: Date }) {
  const now = input.now ?? new Date();
  const organizationId = input.organizationId;
  const assignments = await client.hrSupervisorAssignment.findMany({
    where: {
      organizationId,
      supervisorEmployeeId: input.supervisorEmployeeId,
      supervisorEmployee: { organizationId },
      ...activeAssignmentAt(now),
      AND: [{ OR: [
        { assignmentType: "DIRECT_REPORT", assignedEmployee: { organizationId } },
        { assignmentType: "TEAM", teamScope: { organizationId } },
        { assignmentType: "DEPARTMENT", departmentScope: { organizationId } },
      ] }],
    },
    select: { assignmentType: true, assignedEmployeeId: true, departmentScopeId: true, teamScopeId: true },
  });
  const direct = assignments.flatMap(row => row.assignmentType === "DIRECT_REPORT" && row.assignedEmployeeId ? [row.assignedEmployeeId] : []);
  const departmentIds = new Set(assignments.flatMap(row => row.assignmentType === "DEPARTMENT" && row.departmentScopeId ? [row.departmentScopeId] : []));
  const teamIds = new Set(assignments.flatMap(row => row.assignmentType === "TEAM" && row.teamScopeId ? [row.teamScopeId] : []));
  if (!departmentIds.size && !teamIds.size) return [...new Set(direct)].filter(id => id !== input.supervisorEmployeeId);
  const placement = currentPlacementWhere(organizationId, now);
  const employees = await client.hrEmployee.findMany({
    where: {
      organizationId,
      id: { not: input.supervisorEmployeeId },
      employmentAssignments: { some: {
        AND: [placement, { OR: [{ departmentId: { in: [...departmentIds] } }, { teamId: { in: [...teamIds] } }] }],
      } },
    },
    select: {
      id: true,
      employmentAssignments: { where: placement, orderBy: placementOrder, take: 1, select: { departmentId: true, teamId: true } },
    },
  });
  const scoped = employees.filter(({ employmentAssignments: [current] }) =>
    current && (departmentIds.has(current.departmentId) || (current.teamId && teamIds.has(current.teamId))),
  ).map(({ id }) => id);
  return [...new Set([...direct, ...scoped])].filter(id => id !== input.supervisorEmployeeId);
}

export async function activeSupervisorForEmployee(client: SupervisorClient, input: { organizationId: string; employeeId: string; now?: Date }) {
  const now = input.now ?? new Date();
  const organizationId = input.organizationId;
  const current = await client.hrEmployeeAssignment.findFirst({
    where: { ...currentPlacementWhere(organizationId, now), employeeId: input.employeeId, employee: { organizationId } },
    select: { departmentId: true, teamId: true },
    orderBy: placementOrder,
  });
  const candidates = await client.hrSupervisorAssignment.findMany({
    where: {
      organizationId,
      supervisorEmployeeId: { not: input.employeeId },
      supervisorEmployee: { organizationId },
      ...activeAssignmentAt(now),
      AND: [{ OR: [
        { assignmentType: "DIRECT_REPORT", assignedEmployeeId: input.employeeId, assignedEmployee: { organizationId } },
        ...(current?.teamId ? [{ assignmentType: "TEAM" as const, teamScopeId: current.teamId, teamScope: { organizationId } }] : []),
        ...(current?.departmentId ? [{ assignmentType: "DEPARTMENT" as const, departmentScopeId: current.departmentId, departmentScope: { organizationId } }] : []),
      ] }],
    },
    include: { supervisorEmployee: { include: { user: true } } },
    orderBy: [{ effectiveFrom: "desc" }, { id: "desc" }],
  });
  return candidates.find(row => row.assignmentType === "DIRECT_REPORT" && row.assignedEmployeeId === input.employeeId)
    ?? candidates.find(row => row.assignmentType === "TEAM" && row.teamScopeId === current?.teamId)
    ?? candidates.find(row => row.assignmentType === "DEPARTMENT" && row.departmentScopeId === current?.departmentId)
    ?? null;
}

export async function isCurrentSupervisorReviewer(client: SupervisorClient, input: {
  organizationId: string;
  employeeId: string;
  userId: string;
}) {
  const assignment = await activeSupervisorForEmployee(client, input);
  return assignment?.supervisorEmployee.userId === input.userId
    && Array.isArray(assignment.capabilities)
    && assignment.capabilities.includes("supervisor.review_assigned");
}
