"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";
import { hasCurrentPrimaryAdminAuthority } from "@/lib/hr/permissions/primary-admin";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import { isValidJobPositionName } from "@/lib/hr/organization/position-name";

const route = "/hr/admin/organization";
function normalized(value: string) {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
}
function clean(value: FormDataEntryValue | null, max: number) {
  return String(value ?? "").normalize("NFC").trim().replace(/\s+/g, " ").slice(0, max);
}
function fail(reason: string): never { redirect(`${route}?error=${encodeURIComponent(reason)}`); }

async function actor() {
  const auth = await requireAuthenticatedUser();
  if (!auth.user.isPrimaryAdmin || !auth.roles.includes("ADMIN")) fail("primary_admin_required");
  return auth;
}

async function recheckPrimary(tx: Parameters<typeof hasCurrentPrimaryAdminAuthority>[0], organizationId: string, actorUserId: string) {
  if (!(await hasCurrentPrimaryAdminAuthority(tx, { organizationId, actorUserId }, "recruitment.admin"))) {
    throw new Error("primary_admin_authority_changed");
  }
}

async function audit(tx: Parameters<typeof hasCurrentPrimaryAdminAuthority>[0], input: {
  organizationId: string; actorUserId: string; entityType: string; entityId: string; action: string;
  previousValues?: Record<string, unknown>; newValues?: Record<string, unknown>; reason?: string;
}) {
  await tx.hrAuditEvent.create({ data: {
    organizationId: input.organizationId, actorUserId: input.actorUserId, actorRole: "PRIMARY_ADMIN",
    entityType: input.entityType, entityId: input.entityId, action: input.action,
    previousValues: input.previousValues as Prisma.InputJsonValue | undefined,
    newValues: input.newValues as Prisma.InputJsonValue | undefined,
    reason: input.reason ?? "Primary administrator organizational directory change", correlationId: randomUUID(),
  } });
}

export async function createDepartmentAction(formData: FormData) {
  const auth = await actor();
  const name = clean(formData.get("name"), 100), description = clean(formData.get("description"), 500);
  const key = normalized(name);
  if (!key) fail("department_name_required");
  try {
    await prisma.$transaction(async tx => {
      await recheckPrimary(tx, auth.user.organizationId, auth.user.id);
      const row = await tx.hrDepartment.create({ data: { organizationId: auth.user.organizationId, name, normalizedName: key, description: description || null } });
      await audit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, entityType: "HrDepartment", entityId: row.id, action: "hr.organization.department.created", newValues: { name: row.name, active: row.active } });
    }, { isolationLevel: "Serializable" });
  } catch (error) { if ((error as { code?: string }).code === "P2002") fail("duplicate_department"); fail("department_save_failed"); }
  revalidatePath(route); redirect(`${route}?success=department_saved`);
}

export async function updateDepartmentAction(formData: FormData) {
  const auth = await actor();
  const id = clean(formData.get("id"), 100), name = clean(formData.get("name"), 100), description = clean(formData.get("description"), 500);
  const key = normalized(name), active = formData.get("active") === "on";
  if (!id || !key) fail("department_name_required");
  try {
    await prisma.$transaction(async tx => {
      await recheckPrimary(tx, auth.user.organizationId, auth.user.id);
      const previous = await tx.hrDepartment.findFirstOrThrow({ where: { id, organizationId: auth.user.organizationId } });
      const changed = await tx.hrDepartment.updateMany({ where: { id, organizationId: auth.user.organizationId, updatedAt: previous.updatedAt }, data: { name, normalizedName: key, description: description || null, active } });
      if (changed.count !== 1) throw new Error("stale_department");
      await audit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, entityType: "HrDepartment", entityId: id, action: "hr.organization.department.updated", previousValues: { name: previous.name, active: previous.active }, newValues: { name, active } });
    }, { isolationLevel: "Serializable" });
  } catch (error) { if ((error as { code?: string }).code === "P2002") fail("duplicate_department"); fail("department_update_failed"); }
  revalidatePath(route); redirect(`${route}?success=department_updated`);
}

export async function createJobPositionAction(formData: FormData) {
  const auth = await actor();
  const departmentId = clean(formData.get("departmentId"), 100), name = clean(formData.get("name"), 100), description = clean(formData.get("description"), 500);
  const key = normalized(name);
  if (!departmentId || !key) fail("position_fields_required");
  if (!isValidJobPositionName(name)) fail("position_name_too_short");
  try {
    await prisma.$transaction(async tx => {
      await recheckPrimary(tx, auth.user.organizationId, auth.user.id);
      const department = await tx.hrDepartment.findFirst({ where: { id: departmentId, organizationId: auth.user.organizationId, active: true }, select: { id: true } });
      if (!department) throw new Error("active_department_required");
      const row = await tx.hrJobPosition.create({ data: { organizationId: auth.user.organizationId, departmentId, name, normalizedName: key, description: description || null } });
      await audit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, entityType: "HrJobPosition", entityId: row.id, action: "hr.organization.position.created", newValues: { departmentId, name, active: row.active } });
    }, { isolationLevel: "Serializable" });
  } catch (error) { if ((error as { code?: string }).code === "P2002") fail("duplicate_position"); fail("position_save_failed"); }
  revalidatePath(route); redirect(`${route}?success=position_saved`);
}

export async function updateJobPositionAction(formData: FormData) {
  const auth = await actor();
  const id = clean(formData.get("id"), 100), departmentId = clean(formData.get("departmentId"), 100);
  const name = clean(formData.get("name"), 100), description = clean(formData.get("description"), 500);
  const key = normalized(name), active = formData.get("active") === "on";
  if (!id || !departmentId || !key) fail("position_fields_required");
  if (!isValidJobPositionName(name)) fail("position_name_too_short");
  try {
    await prisma.$transaction(async tx => {
      await recheckPrimary(tx, auth.user.organizationId, auth.user.id);
      const previous = await tx.hrJobPosition.findFirstOrThrow({ where: { id, organizationId: auth.user.organizationId } });
      const references = await Promise.all([
        tx.hrVacancy.count({ where: { jobPositionId: id } }), tx.hrEmployee.count({ where: { jobPositionId: id } }),
        tx.hrRecruitmentOfferVersion.count({ where: { jobPositionId: id } }),
      ]);
      if (departmentId !== previous.departmentId && references.some(Boolean)) throw new Error("referenced_position_department_locked");
      const department = await tx.hrDepartment.findFirst({ where: { id: departmentId, organizationId: auth.user.organizationId, ...(active ? { active: true } : {}) }, select: { id: true } });
      if (!department) throw new Error("active_department_required");
      const changed = await tx.hrJobPosition.updateMany({ where: { id, organizationId: auth.user.organizationId, updatedAt: previous.updatedAt }, data: { departmentId, name, normalizedName: key, description: description || null, active } });
      if (changed.count !== 1) throw new Error("stale_position");
      await audit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, entityType: "HrJobPosition", entityId: id, action: "hr.organization.position.updated", previousValues: { departmentId: previous.departmentId, name: previous.name, active: previous.active }, newValues: { departmentId, name, active } });
    }, { isolationLevel: "Serializable" });
  } catch (error) { if ((error as { code?: string }).code === "P2002") fail("duplicate_position"); fail("position_update_failed"); }
  revalidatePath(route); redirect(`${route}?success=position_updated`);
}

export async function classifyLegacyVacancyAction(formData: FormData) {
  const auth = await actor();
  const vacancyId = clean(formData.get("vacancyId"), 100), departmentId = clean(formData.get("departmentId"), 100);
  const jobPositionId = clean(formData.get("jobPositionId"), 100), reason = clean(formData.get("reason"), 500);
  if (!vacancyId || !departmentId || !jobPositionId || reason.length < 10) fail("classification_fields_required");
  try {
    await prisma.$transaction(async tx => {
      await recheckPrimary(tx, auth.user.organizationId, auth.user.id);
      const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "HrVacancy" WHERE id = ${vacancyId} AND "organizationId" = ${auth.user.organizationId} FOR UPDATE`;
      if (rows.length !== 1) throw new Error("vacancy_scope_changed");
      const position = await tx.hrJobPosition.findFirst({ where: { id: jobPositionId, departmentId, organizationId: auth.user.organizationId,
        active: true, department: { active: true } }, select: { id: true, departmentId: true, name: true, department: { select: { name: true } } } });
      if (!position) throw new Error("active_position_required");
      const changed = await tx.hrVacancy.updateMany({ where: { id: vacancyId, organizationId: auth.user.organizationId, departmentId: null, jobPositionId: null },
        data: { departmentId, jobPositionId, updatedById: auth.user.id } });
      if (changed.count !== 1) throw new Error("already_classified");
      await audit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, entityType: "HrVacancy", entityId: vacancyId,
        action: "hr.organization.legacy_vacancy.classified", previousValues: { departmentId: null, jobPositionId: null },
        newValues: { departmentId, departmentName: position.department.name, jobPositionId, jobPositionName: position.name, classificationOnly: true }, reason });
    }, { isolationLevel: "Serializable" });
  } catch { fail("classification_failed"); }
  revalidatePath(route); revalidatePath("/hr/admin/vacancies");
  redirect(`${route}?success=vacancy_classified`);
}
