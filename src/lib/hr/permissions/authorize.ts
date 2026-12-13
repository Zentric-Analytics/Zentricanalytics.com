import type { HrRoleKey } from "@prisma/client";
import { forbidden, redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getAuthenticatedHrUser } from "@/lib/hr/auth/session";
import { employmentAccessMode } from "@/lib/hr/auth/employment-access";
import { isRetainedHrPermission, isRetainedHrRole, type HrPermissionKey } from "./catalog";
import { supervisedEmployeeIds } from "@/lib/hr/supervisors/scope";
import { hrMfaEnrollmentRequired } from "./mfa-policy";

export { privilegedMfaRequired } from "./mfa-policy";

type HrAccessOptions = { allowMfaEnrollment?: boolean; allowEmployeePreparation?: boolean };

export async function requireAuthenticatedUser(options: HrAccessOptions = {}) {
  const auth = await getAuthenticatedHrUser({ allowEmployeePreparation: true });
  if (!auth) redirect("/hr/login");
  const employeeMfaRequired = !auth.user.mfaEnabled && (auth.accessMode === "preparation" || auth.user.employee?.recruitmentApplicationId);
  if (!options.allowMfaEnrollment && (hrMfaEnrollmentRequired(auth) || employeeMfaRequired)) {
    redirect("/hr/security");
  }
  if (auth.accessMode === "preparation" && !options.allowEmployeePreparation) forbidden();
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

export async function requirePermission(permission: HrPermissionKey, options?: HrAccessOptions) {
  const auth = await requireAuthenticatedUser(options);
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
  if (!user || user.status !== "ACTIVE" || user.deletedAt) return false;
  const employee = user.employee?.organizationId === user.organizationId ? user.employee : null;
  if (user.employee && !employee) return false;
  const target = await prisma.hrEmployee.findFirst({ where: { id: employeeId, organizationId: user.organizationId }, select: { id: true } });
  if (!target) return false;
  const grants = user.roles.filter(({ role }) => role.organizationId === user.organizationId && isRetainedHrRole(role.key));
  if (!grants.length) return false;
  const activation = employee?.recruitmentApplicationId
    ? await prisma.hrRecruitmentActivation.findFirst({
      where: { organizationId: user.organizationId, employeeId: employee.id, employeeActivatedAt: { lte: now } },
      select: { id: true },
    })
    : null;
  if (employmentAccessMode({ employee, roles: grants.map(({ role }) => role.key), activationRecorded: Boolean(activation) }) !== "operational") return false;
  const permissions = new Set(grants.flatMap(({ role }) => role.permissions.filter(({ permission }) => permission.organizationId === user.organizationId && isRetainedHrPermission(permission.key)).map(({ permission }) => permission.key)));
  if (permissions.has("employee.read_all") || employee?.id === employeeId) return true;
  if (!employee || !permissions.has("supervisor.read_team")) return false;
  const employeeIds = await supervisedEmployeeIds(prisma, { organizationId: user.organizationId, supervisorEmployeeId: employee.id, now });
  return employeeIds.includes(employeeId);
}

export const canManageEmployee = canAccessEmployee;
