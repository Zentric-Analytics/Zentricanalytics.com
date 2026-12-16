"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requirePermission } from "@/lib/hr/permissions/authorize";
import { createVacancy, transitionVacancy, vacancyInput } from "@/lib/hr/recruitment/vacancies";
import { prisma } from "@/lib/prisma";
import { delegateVacancyApprovals, endVacancyDelegation } from "@/lib/hr/recruitment/delegation";
import { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";
import { interviewLocalTime } from "@/lib/hr/recruitment/interview-time";
import { enableExistingVacancyHrFallback } from "@/lib/hr/recruitment/vacancy-intake-fallback";
import { hasCurrentPrimaryAdminAuthority } from "@/lib/hr/permissions/primary-admin";

export async function vacancyDelegationAction(formData: FormData) {
  const auth = await requireAuthenticatedUser();
  const vacancyId = z.string().cuid().parse(formData.get("vacancyId"));
  const scope = { vacancyId, organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0] };
  await prisma.$transaction(async (tx) => {
    if (formData.get("operation") === "end") await endVacancyDelegation(tx, scope);
    else await delegateVacancyApprovals(tx, { ...scope,
      reason: z.string().trim().min(1).max(2000).parse(formData.get("reason")),
      delegateUserIds: z.array(z.string().cuid()).min(1).parse(formData.getAll("delegateUserIds")),
    });
  }, { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/vacancies");
}

export async function assignResponsibleHrAction(formData: FormData) {
  const auth = await requireAuthenticatedUser();
  const input = z.object({ vacancyId: z.string().cuid(), responsibleHrUserId: z.preprocess(value => value === "" ? undefined : value, z.string().cuid().optional()) }).parse(Object.fromEntries(formData));
  await prisma.$transaction(async tx => {
    const vacancy = await tx.hrVacancy.findFirstOrThrow({ where: { id: input.vacancyId, organizationId: auth.user.organizationId } });
    const isPrimary = await hasCurrentPrimaryAdminAuthority(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id }, "vacancy.edit");
    if (vacancy.createdById !== auth.user.id && !isPrimary) throw new Error("Only the vacancy creator or primary administrator may assign responsible HR.");
    if (input.responsibleHrUserId) await tx.hrUser.findFirstOrThrow({ where: { id: input.responsibleHrUserId, organizationId: auth.user.organizationId, status: "ACTIVE", deletedAt: null, roles: { some: { revokedAt: null, role: { organizationId: auth.user.organizationId, key: { in: ["ADMIN", "HR_ADMIN"] } } } } } });
    else if (!isPrimary) throw new Error("Only the primary administrator may remove the optional HR assignment.");
    await tx.hrVacancy.update({ where: { id: vacancy.id }, data: { responsibleHrUserId: input.responsibleHrUserId ?? null } });
    const { appendHrAudit } = await import("@/lib/hr/audit");
    await appendHrAudit(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, entityType: "HrVacancy", entityId: vacancy.id, action: input.responsibleHrUserId ? "hr.vacancy.responsible_hr.assigned" : "hr.vacancy.responsible_hr.unassigned", previousValues: { responsibleHrUserId: vacancy.responsibleHrUserId }, newValues: { responsibleHrUserId: input.responsibleHrUserId ?? null } });
  }, { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/vacancies");
}

export type VacancyCreateState = {
  status: "idle" | "success" | "error";
  message?: string;
  fieldErrors?: Record<string, string>;
};

export async function createVacancyWithStateAction(
  _previousState: VacancyCreateState,
  formData: FormData,
): Promise<VacancyCreateState> {
  const auth = await requirePermission("vacancy.create");
  const raw = Object.fromEntries(formData);
  const input = vacancyInput.safeParse({
    ...raw,
    publicSalary: formData.get("publicSalary") === "true",
  });
  if (!input.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of input.error.issues) {
      const field = issue.path.join(".") || "Vacancy";
      if (!fieldErrors[field]) fieldErrors[field] = issue.message;
    }
    return { status: "error", message: "Please correct these vacancy details.", fieldErrors };
  }
  try {
    await prisma.$transaction(tx => createVacancy(tx, {
      ...input.data, organizationId: auth.user.organizationId, actorUserId: auth.user.id,
      actorRole: auth.roles[0],
    }));
  } catch {
    return { status: "error", message: "The vacancy could not be created. Choose an active HR reviewer with application review permission and try again." };
  }
  revalidatePath("/hr/admin/vacancies");
  return { status: "success" };
}

export async function createVacancyAction(formData: FormData) {
  const result = await createVacancyWithStateAction({ status: "idle" }, formData);
  if (result.status === "error") throw new Error(result.message);
}

const transitionInput = z.object({
  vacancyId: z.string().cuid(),
  expectedVersion: z.coerce.number().int().positive(),
  to: z.enum(["PENDING_APPROVAL", "RETURNED_FOR_CORRECTION", "APPROVED", "SCHEDULED", "OPEN", "PAUSED", "CLOSED", "FILLED", "CANCELLED"]),
  reason: z.string().trim().min(3).max(1000),
});

const transitionPermission = {
  PENDING_APPROVAL: "vacancy.submit",
  RETURNED_FOR_CORRECTION: "vacancy.approve",
  APPROVED: "vacancy.approve",
  SCHEDULED: "vacancy.publish",
  OPEN: "vacancy.publish",
  PAUSED: "vacancy.pause",
  CLOSED: "vacancy.close",
  FILLED: "vacancy.fill",
  CANCELLED: "vacancy.cancel",
} as const;

export async function transitionVacancyAction(formData: FormData) {
  const input = transitionInput.parse(Object.fromEntries(formData));
  const auth = await requirePermission(transitionPermission[input.to]);
  let scheduledPublishAt: Date | undefined;
  if (input.to === "SCHEDULED") {
    try {
      scheduledPublishAt = interviewLocalTime(String(formData.get("scheduledPublishAt") ?? ""), String(formData.get("publicationTimeZone") ?? ""));
    } catch (error) {
      throw new Error(error instanceof Error ? error.message.replaceAll("interview", "publication") : "Enter a valid publication date and time zone.");
    }
  }
  await prisma.$transaction((tx) => transitionVacancy(tx, {
    ...input, scheduledPublishAt, organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0],
  }), { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/vacancies");
  revalidatePath("/careers");
}

export type VacancyTransitionState = {
  status: "idle" | "error" | "success";
  message?: string;
};

export async function transitionVacancyWithStateAction(
  _previousState: VacancyTransitionState,
  formData: FormData,
): Promise<VacancyTransitionState> {
  try {
    await transitionVacancyAction(formData);
    return { status: "success", message: "Vacancy updated." };
  } catch (error) {
    // A conflicting eligibility change must stay blocked, but database details
    // are not useful (or appropriate) in browser feedback. Do not retry writes.
    const databaseError = error as { code?: string; meta?: { code?: string } } | null;
    if (databaseError && typeof databaseError.code === "string" && /^P\d{4}$/.test(databaseError.code)) {
      const conflict = databaseError.code === "P2034" ||
        (databaseError.code === "P2010" && ["40001", "40P01", "55P03"].includes(databaseError.meta?.code ?? ""));
      return { status: "error", message: conflict
        ? "The vacancy or its permissions changed while this action was running. Reload the page and try again."
        : "The vacancy could not be updated. Reload the page and try again." };
    }
    const message = error instanceof Error && error.message
      ? error.message
      : "You are not authorized to perform this vacancy action.";
    return { status: "error", message };
  }
}

export async function enableVacancyHrFallbackAction(
  _previousState: VacancyTransitionState, formData: FormData,
): Promise<VacancyTransitionState> {
  const auth = await requirePermission("vacancy.publish");
  const parsed = z.object({
    vacancyId: z.string().cuid(), expectedVersion: z.coerce.number().int().positive(),
    reason: z.string().trim().min(3).max(1000),
  }).safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { status: "error", message: "Reload the vacancy and enter a reason." };
  try {
    await prisma.$transaction(tx => enableExistingVacancyHrFallback(tx, {
      ...parsed.data, organizationId: auth.user.organizationId, actorUserId: auth.user.id,
    }), { isolationLevel: "Serializable" });
  } catch {
    return { status: "error", message: "Fallback could not be enabled. Check the assigned HR person, your publication authority and the vacancy status, then reload." };
  }
  revalidatePath("/hr/admin/vacancies");
  revalidatePath("/careers");
  return { status: "success", message: "Responsible HR fallback enabled. Publication still requires approval." };
}
