"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireAuthenticatedUser, requirePermission } from "@/lib/hr/permissions/authorize";
import { requireEmployeeAccountGrant } from "@/lib/hr/auth/employee-account-grants";
import { createLinkedEmployeeInvitation } from "@/lib/hr/recruitment/employee-access";
import { reconcileRecruitmentEmployment } from "@/lib/hr/recruitment/employment-handover";
import { completeReviewedRecruitment } from "@/lib/hr/recruitment/reviewed-completion";
import { reconcileApprovedStageEvidence } from "@/lib/hr/recruitment/stage-evidence";
import { lockNamedHrEligibility } from "@/lib/hr/recruitment/hr-authority-lock";
import { recordVerifiedEmployeeMailbox } from "@/lib/hr/recruitment/mailbox-proof";
import { requireFinalizedRecruitmentConversionAuthority } from "@/lib/hr/recruitment/final-hiring";

export async function reconcileReviewedFlowAction(_previous: { message: string }, formData: FormData) {
  const auth = await requireAuthenticatedUser();
  const applicationId = z.string().cuid().parse(formData.get("applicationId"));
  try {
    const evidenceOnly = formData.get("operation") === "EVIDENCE";
    await prisma.$transaction(async tx => { await (evidenceOnly ? reconcileApprovedStageEvidence(tx, {
      organizationId: auth.user.organizationId, actorUserId: auth.user.id, applicationId,
    }) : completeReviewedRecruitment(tx, {
      organizationId: auth.user.organizationId, actorUserId: auth.user.id, applicationId,
    })); }, { isolationLevel: "Serializable", timeout: 15000 });
    revalidatePath(`/hr/recruitment/${applicationId}/access`);
    revalidatePath("/hr/admin/recruitment");
    revalidatePath("/hr/admin/handovers", "layout");
    revalidatePath("/hr/admin/employees", "layout");
    return { message: evidenceOnly ? "Matching approved evidence connected. Unsupported checks remain pending." : "Reviewed onboarding connected. No new invitation or activation was performed." };
  } catch {
    return { message: "Reconciliation blocked. Check unresolved handover requirements, exact document reviews, reviewer ownership or existing lifecycle conflicts. No partial completion was saved." };
  }
}

export async function reconcileEmploymentAction(formData: FormData) {
  const auth = await requireAuthenticatedUser();
  const applicationId = z.string().cuid().parse(formData.get("applicationId"));
  await prisma.$transaction(tx => reconcileRecruitmentEmployment(tx, {
    organizationId: auth.user.organizationId, actorUserId: auth.user.id, applicationId,
  }), { isolationLevel: "Serializable" });
  revalidatePath(`/hr/recruitment/${applicationId}/access`);
  revalidatePath("/hr/employee/profile");
  revalidatePath("/hr/admin/employees", "layout");
}

export async function sendLinkedInvitationAction(formData: FormData) {
  const auth = await requirePermission("user.invite");
  const employeeId = z.string().cuid().parse(formData.get("employeeId"));
  await createLinkedEmployeeInvitation({ employeeId, organizationId: auth.user.organizationId, actorUserId: auth.user.id });
  revalidatePath("/hr/recruitment");
}

export async function recordMailboxProofAction(formData: FormData) {
  const auth = await requirePermission("user.update");
  const input = z.object({
    applicationId: z.string().cuid(),
    signedReceipt: z.string().trim().min(1).max(3200),
  }).parse(Object.fromEntries(formData));
  await prisma.$transaction(async (tx) => {
    const app = await tx.jobApplication.findFirstOrThrow({ where: {
      id: input.applicationId, organizationId: auth.user.organizationId, deletedAt: null, status: "Hired",
    }, select: { vacancyId: true, hrEmployee: true } });
    const employee = app.hrEmployee;
    if (!app.vacancyId || !employee || employee.organizationId !== auth.user.organizationId) {
      throw new Error("A linked final conversion and an assigned vacancy are required.");
    }
    await lockNamedHrEligibility(tx, auth.user.organizationId, app.vacancyId, auth.user.id);
    const vacancy = await tx.hrVacancy.findFirstOrThrow({
      where: { id: app.vacancyId, organizationId: auth.user.organizationId },
      select: { responsibleHrUserId: true },
    });
    const actor = await tx.hrUser.findFirstOrThrow({
      where: { id: auth.user.id, organizationId: auth.user.organizationId, status: "ACTIVE" },
      select: { isPrimaryAdmin: true, roles: { where: { revokedAt: null, role: { organizationId: auth.user.organizationId, key: "ADMIN" } }, select: { id: true } } },
    });
    if (vacancy.responsibleHrUserId !== auth.user.id && !(actor.isPrimaryAdmin && actor.roles.length)) {
      throw new Error("Mailbox verification requires the assigned HR reviewer or the primary administrator.");
    }
    await requireEmployeeAccountGrant(tx, {
      organizationId: auth.user.organizationId, actorUserId: auth.user.id, targetEmployeeId: employee.id,
      targetUserId: employee.userId ?? undefined,
    }, "MAILBOX_VERIFY");
    await requireFinalizedRecruitmentConversionAuthority(tx, {
      organizationId: auth.user.organizationId, applicationId: input.applicationId, employeeId: employee.id,
    });
    await recordVerifiedEmployeeMailbox(tx, employee, auth.user.id, input.signedReceipt);
  }, { isolationLevel: "Serializable" });
  revalidatePath(`/hr/recruitment/${input.applicationId}/access`);
}
