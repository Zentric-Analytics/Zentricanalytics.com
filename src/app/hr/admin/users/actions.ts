"use server";
import { revalidatePath } from "next/cache";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { appendHrAudit } from "@/lib/hr/audit";
import { createHrInvitation } from "@/lib/hr/auth/invitations";
import { HrInvitationChangedError } from "@/lib/hr/auth/invitation-errors";
import { normalizeHrEmail, sealHrCredential } from "@/lib/hr/auth/crypto";
import { generateTotpSecret } from "@/lib/hr/auth/totp";
import { requireEmployeeAccountGrant } from "@/lib/hr/auth/employee-account-grants";
import { canAssignRole, HR_ASSIGNABLE_ROLES } from "@/lib/hr/permissions/catalog";
import { requirePermission } from "@/lib/hr/permissions/authorize";
import { revokeAllHrSessions } from "@/lib/hr/auth/session";
import { userDeletionErrorMessage } from "@/lib/hr/users/deletion-errors";
import { releaseHrUserReferencesForDeletion } from "@/lib/hr/users/hard-delete";

export type HrUserDeletionState = {
  status: "idle" | "error" | "success";
  message?: string;
};

function requirePrimaryAdmin(auth: { roles: string[]; user: { isPrimaryAdmin: boolean } }) {
  if (!auth.user.isPrimaryAdmin || !auth.roles.includes("ADMIN")) {
    throw new Error("Only the primary administrator can perform this action.");
  }
}

const createSchema = z.object({ email: z.string().email().max(180), role: z.enum(HR_ASSIGNABLE_ROLES) });
export async function createHrUserAction(formData: FormData) {
  const auth = await requirePermission("user.create");
  requirePrimaryAdmin(auth);
  const input = createSchema.parse(Object.fromEntries(formData));
  if (input.role === "EMPLOYEE") throw new Error("Use the verified employee-linked invitation flow.");
  if (!canAssignRole(auth.roles, input.role)) throw new Error("Forbidden role assignment.");
  const email = normalizeHrEmail(input.email);
  const role = await prisma.hrRole.findUniqueOrThrow({ where: { organizationId_key: { organizationId: auth.user.organizationId, key: input.role } } });
  const user = await prisma.$transaction(async (tx) => {
    await requireEmployeeAccountGrant(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id }, "INVITATION_ISSUE");
    const created = await tx.hrUser.create({ data: { organizationId: auth.user.organizationId, email } });
    await tx.hrUserRole.create({ data: { userId: created.id, roleId: role.id, assignedById: auth.user.id } });
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrUser", entityId: created.id, action: "hr.user.created", newValues: { email, role: input.role } });
    return created;
  }).catch(async (error: unknown) => {
    // A concurrent or repeated submission can lose the unique-email insert.
    // Recover only the exact pending identity/role, never alter existing access.
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
    const existing = await prisma.hrUser.findFirst({
      where: { organizationId: auth.user.organizationId, email, status: "INVITED", passwordHash: null, isPrimaryAdmin: false },
      include: { roles: { where: { revokedAt: null } } },
    });
    if (!existing || existing.roles.length !== 1 || existing.roles[0].roleId !== role.id) throw error;
    return existing;
  });
  await createHrInvitation({ organizationId: auth.user.organizationId, userId: user.id, createdById: auth.user.id, recipient: email });
  revalidatePath("/hr/admin/users");
}

export async function suspendHrUserAction(formData: FormData) {
  const auth = await requirePermission("user.suspend");
  const userId = z.string().min(1).parse(formData.get("userId"));
  if (userId === auth.user.id) throw new Error("You cannot suspend your current account.");
  const target = await prisma.hrUser.findFirstOrThrow({ where: { id: userId, organizationId: auth.user.organizationId }, include: { roles: { where: { revokedAt: null }, include: { role: true } } } });
  if (target.isPrimaryAdmin) throw new Error("The primary administrator cannot be suspended.");
  const targetIsAdmin = target.roles.some(({ role }) => role.key === "ADMIN");
  if (targetIsAdmin && !auth.roles.includes("ADMIN")) throw new Error("Only an ADMIN can suspend another ADMIN.");
  await prisma.$transaction(async (tx) => {
    if (targetIsAdmin) {
      const activeAdmins = await tx.hrUserRole.count({ where: { revokedAt: null, role: { organizationId: auth.user.organizationId, key: "ADMIN" }, user: { status: "ACTIVE" } } });
      if (activeAdmins <= 1) throw new Error("The final active ADMIN cannot be suspended.");
    }
    await tx.hrUser.update({ where: { id: target.id }, data: { status: "SUSPENDED", suspendedAt: new Date() } });
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrUser", entityId: target.id, action: "hr.user.suspended", previousValues: { status: target.status }, newValues: { status: "SUSPENDED" } });
  });
  await revokeAllHrSessions(target.id);
  revalidatePath("/hr/admin/users");
}

export async function reactivateHrUserAction(formData: FormData) {
  const auth = await requirePermission("user.update");
  const userId = z.string().cuid().parse(formData.get("userId"));
  const target = await prisma.hrUser.findFirstOrThrow({ where: { id: userId, organizationId: auth.user.organizationId, status: { in: ["SUSPENDED", "DISABLED"] } } });
  await prisma.$transaction(async (tx) => {
    await tx.hrUser.update({ where: { id: target.id }, data: { status: target.passwordHash ? "ACTIVE" : "INVITED", suspendedAt: null } });
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrUser", entityId: target.id, action: "hr.user.reactivated", previousValues: { status: target.status }, newValues: { status: target.passwordHash ? "ACTIVE" : "INVITED" } });
  }, { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/users");
}

const roleChangeSchema = z.object({ userId: z.string().cuid(), role: z.enum(HR_ASSIGNABLE_ROLES) });
export async function assignHrRoleAction(formData: FormData) {
  const auth = await requirePermission("user.role.assign");
  const input = roleChangeSchema.parse(Object.fromEntries(formData));
  if (input.role === "ADMIN") requirePrimaryAdmin(auth);
  if (!canAssignRole(auth.roles, input.role)) throw new Error("Forbidden role assignment.");
  const [target, role] = await Promise.all([
    prisma.hrUser.findFirstOrThrow({ where: { id: input.userId, organizationId: auth.user.organizationId } }),
    prisma.hrRole.findUniqueOrThrow({ where: { organizationId_key: { organizationId: auth.user.organizationId, key: input.role } } }),
  ]);
  await prisma.$transaction(async (tx) => {
    await tx.hrUserRole.upsert({ where: { userId_roleId: { userId: target.id, roleId: role.id } }, update: { revokedAt: null, assignedById: auth.user.id, assignedAt: new Date() }, create: { userId: target.id, roleId: role.id, assignedById: auth.user.id } });
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrUserRole", entityId: target.id, action: "hr.user.role.assigned", newValues: { userId: target.id, role: input.role } });
  });
  await revokeAllHrSessions(target.id);
  revalidatePath("/hr/admin/users");
}

export async function revokeHrRoleAction(formData: FormData) {
  const auth = await requirePermission("user.role.revoke");
  const input = roleChangeSchema.parse(Object.fromEntries(formData));
  if (input.role === "ADMIN") requirePrimaryAdmin(auth);
  if (!canAssignRole(auth.roles, input.role)) throw new Error("Forbidden role revocation.");
  const role = await prisma.hrRole.findUniqueOrThrow({ where: { organizationId_key: { organizationId: auth.user.organizationId, key: input.role } } });
  await prisma.$transaction(async (tx) => {
    const assignment = await tx.hrUserRole.findFirstOrThrow({ where: { userId: input.userId, roleId: role.id, revokedAt: null, user: { organizationId: auth.user.organizationId } } });
    if (input.role === "ADMIN") {
      // Count who remains, not the target: an invited/suspended administrator
      // does not contribute to the active-admin count in the first place.
      const remainingActiveAdmins = await tx.hrUserRole.count({ where: {
        roleId: role.id, revokedAt: null, userId: { not: input.userId },
        user: { organizationId: auth.user.organizationId, status: "ACTIVE" },
      } });
      if (remainingActiveAdmins < 1) throw new Error("The final active ADMIN role cannot be revoked.");
    }
    await tx.hrUserRole.update({ where: { id: assignment.id }, data: { revokedAt: new Date() } });
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrUserRole", entityId: assignment.id, action: "hr.user.role.revoked", previousValues: { userId: input.userId, role: input.role, revokedAt: null }, newValues: { revoked: true } });
  }, { isolationLevel: "Serializable" });
  await revokeAllHrSessions(input.userId);
  revalidatePath("/hr/admin/users");
}

export async function resendHrInvitationAction(formData: FormData) {
  const auth = await requirePermission("user.invite");
  requirePrimaryAdmin(auth);
  const userId = z.string().cuid().parse(formData.get("userId"));
  const replaceInvitationId = z.string().cuid().parse(formData.get("invitationId"));
  const target = await prisma.hrUser.findFirstOrThrow({ where: { id: userId, organizationId: auth.user.organizationId, status: "INVITED" } });
  await createHrInvitation({ organizationId: auth.user.organizationId, userId: target.id, createdById: auth.user.id, recipient: target.email, replaceInvitationId });
  revalidatePath("/hr/admin/users");
}

export async function resendHrInvitationWithStateAction(
  _previous: { status: "idle" | "success" | "error"; message?: string },
  formData: FormData,
): Promise<{ status: "idle" | "success" | "error"; message?: string }> {
  try {
    await resendHrInvitationAction(formData);
    return { status: "success", message: "Replacement invitation queued." };
  } catch (error) {
    if (error instanceof HrInvitationChangedError) {
      return { status: "error", message: "Invitation changed. Reload this page before requesting another resend. No new email was sent." };
    }
    // Preserve authentication redirects and unexpected failures; never expose raw errors.
    throw error;
  }
}

export async function cancelHrInvitationAction(formData: FormData) {
  const auth = await requirePermission("user.invite");
  requirePrimaryAdmin(auth);
  const userId = z.string().cuid().parse(formData.get("userId"));
  const target = await prisma.hrUser.findFirstOrThrow({ where: { id: userId, organizationId: auth.user.organizationId, status: "INVITED" } });
  await prisma.$transaction(async (tx) => {
    await requireEmployeeAccountGrant(tx, {
      organizationId: auth.user.organizationId, actorUserId: auth.user.id, targetUserId: target.id,
    }, "INVITATION_REVOKE");
    await tx.$queryRaw`SELECT id FROM "HrUser" WHERE id = ${target.id} AND "organizationId" = ${auth.user.organizationId} FOR UPDATE`;
    const cancelled = await tx.hrAccountInvitation.updateMany({
      where: { organizationId: auth.user.organizationId, userId: target.id, status: "ACTIVE", usedAt: null },
      data: { status: "REVOKED" },
    });
    if (!cancelled.count) throw new Error("There is no active invitation to cancel.");
    await appendHrAudit(tx, {
      organizationId: auth.user.organizationId,
      actorUserId: auth.user.id,
      actorRole: auth.roles[0],
      entityType: "HrAccountInvitation",
      entityId: target.id,
      action: "hr.invitation.cancelled",
      newValues: { userId: target.id, invitationsCancelled: cancelled.count },
      reason: "Cancelled by primary administrator",
    });
  });
  revalidatePath("/hr/admin/users");
}

export async function archiveHrInvitationAction(formData: FormData) {
  const auth = await requirePermission("user.invite");
  const invitationId = z.string().cuid().parse(formData.get("invitationId"));
  await prisma.$transaction(async (tx) => {
    const invitation = await tx.hrAccountInvitation.findFirstOrThrow({
      where: { id: invitationId, organizationId: auth.user.organizationId },
      include: { user: { include: { employee: { select: { id: true } } } } },
    });
    const grant = await requireEmployeeAccountGrant(tx, {
      organizationId: auth.user.organizationId, actorUserId: auth.user.id,
      targetUserId: invitation.userId, targetInvitationId: invitation.id, targetEmployeeId: invitation.user.employee?.id,
    }, "INVITATION_ARCHIVE");
    await tx.$queryRaw`SELECT id FROM "HrUser" WHERE id = ${invitation.userId} AND "organizationId" = ${auth.user.organizationId} FOR UPDATE`;
    if (invitation.archivedAt) return;
    const now = new Date();
    const correlationId = randomUUID();
    const archived = await tx.hrAccountInvitation.updateMany({
      where: {
        id: invitation.id, organizationId: auth.user.organizationId, userId: invitation.userId,
        usedAt: null, archivedAt: null,
        OR: [{ status: "REVOKED" }, { status: "ACTIVE", expiresAt: { lte: now } }],
      },
      data: { status: "REVOKED", archivedAt: now, archivedById: auth.user.id,
        archiveApprovalReference: grant.approvalReference ?? `PRIMARY_ADMIN:${correlationId}` },
    });
    if (!archived.count) throw new Error("Only a cancelled or expired unused invitation can be archived.");
    await appendHrAudit(tx, {
      organizationId: auth.user.organizationId,
      actorUserId: auth.user.id,
      actorRole: auth.roles[0],
      entityType: "HrAccountInvitation",
      entityId: invitation.id,
      action: "hr.invitation.archived",
      newValues: { grantId: grant.id, authority: grant.authority, historyPreserved: true },
      reason: "Archived under scoped account authority",
      correlationId,
    });
  });
  revalidatePath("/hr/admin/users");
}

export async function softDeleteHrUserAction(formData: FormData) {
  const auth = await requirePermission("user.update");
  requirePrimaryAdmin(auth);
  const userId = z.string().cuid().parse(formData.get("userId"));
  const reason = z.string().trim().min(3).max(500).parse(formData.get("reason"));
  if (userId === auth.user.id) throw new Error("The primary administrator cannot delete their own account.");
  const target = await prisma.hrUser.findFirstOrThrow({ where: { id: userId, organizationId: auth.user.organizationId, isPrimaryAdmin: false, status: { not: "DELETED" } } });
  await prisma.$transaction(async (tx) => {
    await tx.hrAccountInvitation.updateMany({ where: { userId: target.id, status: "ACTIVE" }, data: { status: "REVOKED" } });
    await tx.hrUserRole.updateMany({ where: { userId: target.id, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.hrUser.update({
      where: { id: target.id },
      data: { status: "DELETED", deletedAt: new Date(), deletedById: auth.user.id, suspendedAt: new Date() },
    });
    await appendHrAudit(tx, {
      organizationId: auth.user.organizationId,
      actorUserId: auth.user.id,
      actorRole: auth.roles[0],
      entityType: "HrUser",
      entityId: target.id,
      action: "hr.user.soft_deleted",
      previousValues: { status: target.status, email: target.email },
      newValues: { status: "DELETED" },
      reason,
    });
  }, { isolationLevel: "Serializable" });
  await revokeAllHrSessions(target.id);
  revalidatePath("/hr/admin/users");
}

export async function softDeleteHrUserWithStateAction(
  _previousState: HrUserDeletionState,
  formData: FormData,
): Promise<HrUserDeletionState> {
  try {
    await softDeleteHrUserAction(formData);
    return { status: "success", message: "The user was soft-deleted." };
  } catch (error) {
    return { status: "error", message: userDeletionErrorMessage(error) };
  }
}

export async function hardDeleteHrUserAction(formData: FormData) {
  const auth = await requirePermission("user.update");
  requirePrimaryAdmin(auth);
  const userId = z.string().cuid().parse(formData.get("userId"));
  const reason = z.string().trim().min(3).max(500).parse(formData.get("reason"));
  const target = await prisma.hrUser.findFirstOrThrow({
    where: { id: userId, organizationId: auth.user.organizationId, status: "DELETED", isPrimaryAdmin: false },
  });
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('zentric.primary_admin_hard_delete', 'on', true)`;
      if (await tx.hrAccountInvitation.count({ where: { userId: target.id, organizationId: auth.user.organizationId } })) {
        throw new Error("Invitation and delivery history require a separately approved records disposition.");
      }
      await appendHrAudit(tx, {
        organizationId: auth.user.organizationId,
        actorUserId: auth.user.id,
        actorRole: auth.roles[0],
        entityType: "HrUser",
        entityId: target.id,
        action: "hr.user.hard_deleted",
        previousValues: { status: target.status, email: target.email, deletedAt: target.deletedAt },
        newValues: { status: "PERMANENTLY_DELETED", retainedOwnershipTransferredTo: auth.user.id },
        reason,
      });
      const releasedReferences = await releaseHrUserReferencesForDeletion(tx, target.id, auth.user.id);
      await appendHrAudit(tx, {
        organizationId: auth.user.organizationId,
        actorUserId: auth.user.id,
        actorRole: auth.roles[0],
        entityType: "HrUser",
        entityId: target.id,
        action: "hr.user.retained_references_released",
        previousValues: { userId: target.id },
        newValues: releasedReferences,
        reason,
      });
      await tx.hrUser.delete({ where: { id: target.id } });
    }, { isolationLevel: "Serializable", timeout: 30_000 });
  } catch {
    throw new Error("The permanent deletion could not be completed.");
  }
  revalidatePath("/hr/admin/users");
}

export async function hardDeleteHrUserWithStateAction(
  _previousState: HrUserDeletionState,
  formData: FormData,
): Promise<HrUserDeletionState> {
  try {
    await hardDeleteHrUserAction(formData);
    return { status: "success", message: "The user was permanently deleted from the database." };
  } catch (error) {
    return { status: "error", message: userDeletionErrorMessage(error) };
  }
}

const employeeLinkSchema = z.object({ userId: z.string().cuid(), employeeId: z.string().cuid().optional().or(z.literal("")).transform((value) => value || undefined) });
export async function linkHrUserEmployeeAction(formData: FormData) {
  const auth = await requirePermission("user.update");
  const input = employeeLinkSchema.parse(Object.fromEntries(formData));
  await prisma.$transaction(async (tx) => {
    const target = await tx.hrUser.findFirstOrThrow({ where: { id: input.userId, organizationId: auth.user.organizationId } });
    const next = input.employeeId ? await tx.hrEmployee.findFirstOrThrow({ where: { id: input.employeeId, organizationId: auth.user.organizationId } }) : null;
    const previous = await tx.hrEmployee.findFirst({ where: { userId: target.id, organizationId: auth.user.organizationId }, select: { id: true, recruitmentApplicationId: true } });
    if (previous?.recruitmentApplicationId || next?.recruitmentApplicationId) {
      throw new Error("Use the governed employee-linked account workflow for recruitment identities.");
    }
    if (previous) await tx.hrEmployee.update({ where: { id: previous.id }, data: { userId: null } });
    if (input.employeeId) await tx.hrEmployee.update({ where: { id: input.employeeId }, data: { userId: target.id } });
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrUser", entityId: target.id, action: "hr.user.employee_link.updated", previousValues: { employeeId: previous?.id }, newValues: { employeeId: input.employeeId } });
  }, { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/users");
}

const resetMfaSchema = z.object({ userId: z.string().cuid(), reason: z.string().trim().min(3).max(500) });
export async function resetHrUserMfaAction(formData: FormData) {
  const auth = await requirePermission("user.update");
  if (!auth.roles.includes("ADMIN")) throw new Error("Only an ADMIN can reset MFA.");
  const input = resetMfaSchema.parse(Object.fromEntries(formData));
  if (input.userId === auth.user.id) throw new Error("Use account security to manage your own MFA.");
  await prisma.$transaction(async (tx) => {
    const target = await tx.hrUser.findFirstOrThrow({ where: {
      id: input.userId, organizationId: auth.user.organizationId, status: "ACTIVE", mfaEnabled: true, isPrimaryAdmin: false,
    }, include: { employee: { select: { id: true } } } });
    const grant = await requireEmployeeAccountGrant(tx, {
      organizationId: auth.user.organizationId, actorUserId: auth.user.id,
      targetUserId: target.id, targetEmployeeId: target.employee?.id,
    }, "MFA_RESET");
    const reset = await tx.hrUser.updateMany({ where: { id: target.id, organizationId: auth.user.organizationId, mfaEnabled: true },
      data: { mfaEnabled: false, mfaSecretEncrypted: sealHrCredential(generateTotpSecret()), mfaLastUsedStep: null } });
    if (reset.count !== 1) throw new Error("Account security changed. Reload and try again.");
    await tx.hrSession.updateMany({ where: { userId: target.id, revokedAt: null }, data: { revokedAt: new Date() } });
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrUser", entityId: target.id, action: "hr.auth.mfa.admin_reset", reason: input.reason, previousValues: { mfaEnabled: true }, newValues: { mfaEnabled: false, grantId: grant.id, authority: grant.authority } });
  }, { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/users");
}
