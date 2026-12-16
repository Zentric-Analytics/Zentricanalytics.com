import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { createOpaqueToken, hashOpaqueToken } from "./crypto";
import { HR_PERMISSIONS, isRetainedHrPermission, isRetainedHrRole } from "../permissions/catalog";
import { isPrimaryAdministrator, primaryAdminMfaSatisfied } from "../permissions/primary-admin";
import { employmentAccessMode } from "./employment-access";

export const HR_SESSION_COOKIE = "za_hr_session";
const DEFAULT_TTL_SECONDS = 60 * 60 * 8;

export function effectiveHrPermissions(input: {
  rolePermissions: Iterable<string>;
  accessMode: string;
  isPrimaryAdmin: boolean;
  roles: readonly string[];
  mfaEnabled: boolean;
  mfaSecretEncrypted?: string | null;
}) {
  const permissions = new Set(input.accessMode === "preparation" ? [] : input.rolePermissions);
  if (input.accessMode !== "preparation" &&
      isPrimaryAdministrator({ isPrimaryAdmin: input.isPrimaryAdmin, roles: input.roles }) &&
      primaryAdminMfaSatisfied(input)) {
    for (const permission of HR_PERMISSIONS) permissions.add(permission);
  }
  return permissions;
}

function sessionTtlSeconds() {
  const configured = Number(process.env.AUTH_SESSION_TTL);
  return Number.isSafeInteger(configured) && configured >= 900 ? configured : DEFAULT_TTL_SECONDS;
}

export async function createHrSession(userId: string, context?: { ipHash?: string; userAgent?: string }) {
  const token = createOpaqueToken();
  const ttl = sessionTtlSeconds();
  await prisma.hrSession.create({ data: { userId, tokenHash: hashOpaqueToken(token), expiresAt: new Date(Date.now() + ttl * 1000), ...context } });
  const jar = await cookies();
  jar.set(HR_SESSION_COOKIE, "", { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", maxAge: 0, path: "/hr" });
  jar.set(HR_SESSION_COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", maxAge: ttl, path: "/" });
}

export async function revokeCurrentHrSession() {
  const jar = await cookies();
  const token = jar.get(HR_SESSION_COOKIE)?.value;
  if (token) await prisma.hrSession.updateMany({ where: { tokenHash: hashOpaqueToken(token), revokedAt: null }, data: { revokedAt: new Date() } });
  jar.set(HR_SESSION_COOKIE, "", { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", maxAge: 0, path: "/" });
  jar.set(HR_SESSION_COOKIE, "", { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", maxAge: 0, path: "/hr" });
}

export async function revokeAllHrSessions(userId: string) {
  await prisma.hrSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
}

export async function rotateCurrentHrSession(context?: { ipHash?: string; userAgent?: string }) {
  const jar = await cookies();
  const currentToken = jar.get(HR_SESSION_COOKIE)?.value;
  if (!currentToken) return false;
  const token = createOpaqueToken();
  const now = new Date();
  const rotated = await prisma.$transaction(async (tx) => {
    const current = await tx.hrSession.findUnique({ where: { tokenHash: hashOpaqueToken(currentToken) }, include: { user: true } });
    if (!current || current.revokedAt || current.expiresAt <= now || current.user.status !== "ACTIVE") return null;
    const revoked = await tx.hrSession.updateMany({ where: { id: current.id, revokedAt: null }, data: { revokedAt: now } });
    if (!revoked.count) return null;
    await tx.hrSession.create({ data: { userId: current.userId, tokenHash: hashOpaqueToken(token), expiresAt: current.expiresAt, ...context } });
    return current.expiresAt;
  });
  if (!rotated) return false;
  jar.set(HR_SESSION_COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", maxAge: Math.max(1, Math.floor((rotated.getTime() - now.getTime()) / 1000)), path: "/" });
  return true;
}

export async function getAuthenticatedHrUser(options: { allowEmployeePreparation?: boolean } = {}) {
  const token = (await cookies()).get(HR_SESSION_COOKIE)?.value;
  if (!token) return null;
  const session = await prisma.hrSession.findUnique({
    where: { tokenHash: hashOpaqueToken(token) },
    include: { user: { include: { employee: true, roles: { where: { revokedAt: null }, include: { role: { include: { permissions: { include: { permission: true } } } } } } } } },
  });
  const now = new Date();
  if (!session || session.revokedAt || session.expiresAt <= now || session.user.status !== "ACTIVE" || session.user.deletedAt || session.user.suspendedAt) return null;
  const grants = session.user.roles.filter(({ role }) => role.organizationId === session.user.organizationId && isRetainedHrRole(role.key)).map(grant => ({
    ...grant, role: { ...grant.role, permissions: grant.role.permissions.filter(({ permission }) => permission.organizationId === session.user.organizationId && isRetainedHrPermission(permission.key)) },
  }));
  if (!grants.length || (session.user.employee && session.user.employee.organizationId !== session.user.organizationId)) return null;
  const employee = session.user.employee;
  const roles = grants.map(({ role }) => role.key);
  const activation = employee?.recruitmentApplicationId && ["ACTIVE", "ON_LEAVE", "NOTICE_PERIOD"].includes(employee.employmentStatus)
    ? await prisma.hrRecruitmentActivation.findFirst({
      where: { organizationId: session.user.organizationId, employeeId: employee.id, employeeActivatedAt: { lte: now } },
      select: { id: true },
    })
    : null;
  const accessMode = employmentAccessMode({ roles, employee, activationRecorded: Boolean(activation) });
  if (accessMode === "denied") return null;
  if (!options.allowEmployeePreparation && (accessMode === "preparation" || (employee?.recruitmentApplicationId && !session.user.mfaEnabled))) return null;
  const activeGrants = accessMode === "preparation" ? grants.filter(({ role }) => role.key === "EMPLOYEE") : grants;
  const rolePermissions = activeGrants.flatMap(({ role }) => role.permissions.map(({ permission }) => permission.key));
  const permissions = effectiveHrPermissions({ rolePermissions, accessMode, isPrimaryAdmin: session.user.isPrimaryAdmin,
    roles: activeGrants.map(({ role }) => role.key), mfaEnabled: session.user.mfaEnabled,
    mfaSecretEncrypted: session.user.mfaSecretEncrypted });
  return { sessionId: session.id, user: { ...session.user, roles: activeGrants }, roles: activeGrants.map(({ role }) => role.key), permissions, accessMode };
}
