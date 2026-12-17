import { HrAdminShell } from "@/components/HrAdminShell";
import { prisma } from "@/lib/prisma";
import type { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";
import { type HrPermissionKey } from "@/lib/hr/permissions/catalog";

const links: Array<[string, string, HrPermissionKey?]> = [["Dashboard","/hr/admin/dashboard","employee.read_all"],["Hiring Teams","/hr/admin/hiring-teams","hiring_team.view"],["Vacancies","/hr/admin/vacancies","vacancy.view"],["Recruitment & Pre-hire","/hr/recruitment","application.view"],["Reports","/hr/admin/reports","report.read"],["Employees","/hr/admin/employees","employee.read_all"],["Users","/hr/admin/users","user.read"],["Documents","/hr/admin/documents","document.read_employee"],["Audit","/hr/admin/audit","audit.read"],["Settings","/hr/admin/settings","settings.manage"],["Security","/hr/security"]];

export async function HrAdminFrame({ auth, recruitmentOnly = false, children }: { auth: Awaited<ReturnType<typeof requireAuthenticatedUser>>; recruitmentOnly?: boolean; children: React.ReactNode }) {
  const visibleLinks = recruitmentOnly ? [["Recruitment & Pre-hire", "/hr/recruitment"]] : links.filter(([, , permission]) => !permission || auth.permissions.has(permission));
  const primaryAdminLinks = !recruitmentOnly && auth.user.isPrimaryAdmin && auth.roles.includes("ADMIN")
    ? [["Organization", "/hr/admin/organization"]] as Array<[string, string]>
    : [];
  const [organization, notifications] = await Promise.all([
    prisma.hrOrganization.findUnique({ where: { id: auth.user.organizationId }, select: { name: true } }),
    prisma.hrNotification.findMany({ where: { organizationId: auth.user.organizationId, userId: auth.user.id }, orderBy: { createdAt: "desc" }, take: 100, select: { id: true, category: true, title: true, body: true, href: true, readAt: true, createdAt: true } }),
  ]);
  const serialized = notifications.map(item => ({ ...item, readAt: item.readAt?.toISOString() ?? null, createdAt: item.createdAt.toISOString() }));
  return <HrAdminShell workspaceHref={recruitmentOnly ? "/hr/employee" : "/hr"} email={auth.user.email} role={auth.roles[0] ?? "Administrator"} organization={organization?.name ?? "Zentric Analytics"} unread={notifications.filter(item => !item.readAt).length} notifications={serialized} allowedLinks={[...visibleLinks, ...primaryAdminLinks].map(([, href]) => href)}>{children}</HrAdminShell>;
}
