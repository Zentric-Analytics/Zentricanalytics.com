import type { HrRoleKey } from "@prisma/client";
import { forbidden, redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getAuthenticatedHrUser } from "@/lib/hr/auth/session";
import type { HrPermissionKey } from "./catalog";
import { supervisedEmployeeIds } from "@/lib/hr/supervisors/scope";
import { hrMfaEnrollmentRequired } from "./mfa-policy";

export { privilegedMfaRequired } from "./mfa-policy";

export async function requireAuthenticatedUser(options: { allowMfaEnrollment?: boolean } = {}) {
  const auth = await getAuthenticatedHrUser();
  if (!auth) redirect("/hr/login");
  if (!options.allowMfaEnrollment && hrMfaEnrollmentRequired(auth)) redirect("/hr/security");
  return auth;
}

export async function requireRole(role: HrRoleKey) {
  const auth = await requireAuthenticatedUser();
  if (!auth.roles.includes(role)) forbidden();
  return auth;
}

export async function requireAnyRole(roles: HrRoleKey[]) {
  const auth = await requireAuthenticatedUser();
  if (!roles.some((role) => auth.roles.includes(role))) forbidden();
  return auth;
}

export async function requirePermission(permission: HrPermissionKey) {
  const auth = await requireAuthenticatedUser();
  if (!auth.permissions.has(permission)) forbidden();
  return auth;
}

export async function requireAnyPermission(permissions: HrPermissionKey[]) {
  const auth = await requireAuthenticatedUser();
  if (!permissions.some((permission) => auth.permissions.has(permission))) forbidden();
  return auth;
}

export async function canAccessEmployee(userId: string, employeeId: string, now = new Date()) {
  const user = await prisma.hrUser.findUnique({ where: { id: userId }, include: { employee: true, roles: { where: { revokedAt: null }, include: { role: { include: { permissions: { include: { permission: true } } } } } } } });
  if (!user || user.status !== "ACTIVE") return false;
  const employee = user.employee?.organizationId === user.organizationId ? user.employee : null;
  const target = await prisma.hrEmployee.findFirst({ where: { id: employeeId, organizationId: user.organizationId }, select: { id: true } });
  if (!target) return false;
  const permissions = new Set(user.roles.filter(({ role }) => role.organizationId === user.organizationId).flatMap(({ role }) => role.permissions.filter(({ permission }) => permission.organizationId === user.organizationId).map(({ permission }) => permission.key)));
  if (permissions.has("employee.read_all") || employee?.id === employeeId) return true;
  if (!employee || !permissions.has("supervisor.read_team")) return false;
  const employeeIds = await supervisedEmployeeIds(prisma, { organizationId: user.organizationId, supervisorEmployeeId: employee.id, now });
  return employeeIds.includes(employeeId);
}

export const canManageEmployee = canAccessEmployee;
