import { activeAssignmentAt } from "@/lib/hr/supervisors/scope";
import { forbidden } from "next/navigation";
import { HrPortalShell } from "@/components/HrPortalShell";
import { prisma } from "@/lib/prisma";
import { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";
const links: Array<[string,string]> = [["Dashboard","/hr/supervisor"],["My Team","/hr/supervisor/team"],["Team Performance","/hr/supervisor/performance"],["Team compensation","/hr/supervisor/compensation"],["Team Time","/hr/supervisor/time"],["Workforce Requests","/hr/supervisor/workforce"],["Review Tasks","/hr/supervisor/tasks"],["Leave Requests","/hr/supervisor/leave"],["Onboarding Tasks","/hr/supervisor/onboarding"],["Assigned Workflows","/hr/supervisor/reviews"],["Notifications","/hr/notifications"],["Security","/hr/security"]];
export default async function SupervisorLayout({ children }: { children: React.ReactNode }) { const auth = await requireAuthenticatedUser(); if (!auth.user.employee) forbidden(); const assignment = await prisma.hrSupervisorAssignment.findFirst({ where: { organizationId: auth.user.organizationId, supervisorEmployeeId: auth.user.employee.id, ...activeAssignmentAt(new Date()) }, select: { id: true } }); if (!assignment) forbidden(); return <HrPortalShell title="Supervisor workspace" email={auth.user.email} links={links}>{children}</HrPortalShell>; }
