"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { runEmployeeActivation } from "@/lib/hr/recruitment/activation-runner";
import { prisma } from "@/lib/prisma";
import { requireAuthenticatedUser, requirePermission } from "@/lib/hr/permissions/authorize";
import { createLinkedEmployeeInvitation } from "@/lib/hr/recruitment/employee-access";
import { reconcileRecruitmentEmployment } from "@/lib/hr/recruitment/employment-handover";
import { completeReviewedRecruitment } from "@/lib/hr/recruitment/reviewed-completion";
import { reconcileApprovedStageEvidence } from "@/lib/hr/recruitment/stage-evidence";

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

export async function activateLinkedEmployeeAction(formData: FormData) {
  const auth = await requirePermission("employee.activate");
  const applicationId = z.string().cuid().parse(formData.get("applicationId"));
  const employee = await prisma.hrEmployee.findFirstOrThrow({
    where: { organizationId: auth.user.organizationId, recruitmentApplicationId: applicationId },
    select: { id: true },
  });
  const result = await runEmployeeActivation({ employeeId: employee.id, organizationId: auth.user.organizationId,
    actorUserId: auth.user.id, source: "USER" });
  revalidatePath(`/hr/recruitment/${applicationId}/access`);
  revalidatePath("/hr/admin/employees", "layout");
  const status = result.reasonCode ?? result.status;
  redirect(`/hr/recruitment/${applicationId}/access?activation=${encodeURIComponent(status)}`);
}
