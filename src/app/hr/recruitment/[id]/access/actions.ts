"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { runEmployeeActivation } from "@/lib/hr/recruitment/activation-runner";
import { prisma } from "@/lib/prisma";
import { requireAuthenticatedUser, requirePermission } from "@/lib/hr/permissions/authorize";
import { confirmCompanyMailboxAccess, createCompanyMailboxSetup, createLinkedEmployeeInvitation } from "@/lib/hr/recruitment/employee-access";
import { reconcileRecruitmentEmployment } from "@/lib/hr/recruitment/employment-handover";
import { reconcileApprovedStageEvidence } from "@/lib/hr/recruitment/stage-evidence";

export async function reconcileReviewedFlowAction(_previous: { message: string }, formData: FormData) {
  const auth = await requireAuthenticatedUser();
  const applicationId = z.string().cuid().parse(formData.get("applicationId"));
  try {
    await prisma.$transaction(tx => reconcileApprovedStageEvidence(tx, {
      organizationId: auth.user.organizationId, actorUserId: auth.user.id, applicationId,
    }), { isolationLevel: "Serializable", timeout: 15000 });
    revalidatePath(`/hr/recruitment/${applicationId}/access`);
    revalidatePath("/hr/admin/recruitment");
    revalidatePath("/hr/admin/handovers", "layout");
    revalidatePath("/hr/admin/employees", "layout");
    return { message: "Matching approved evidence connected. Unsupported checks remain pending." };
  } catch {
    return { message: "Reconciliation blocked. Check handover requirements, exact document reviews and reviewer ownership. No partial completion was saved." };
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
  const input = z.object({ employeeId: z.string().cuid(), replaceInvitationId: z.string().cuid().optional() }).parse(Object.fromEntries(formData));
  await createLinkedEmployeeInvitation({ ...input, organizationId: auth.user.organizationId, actorUserId: auth.user.id });
  revalidatePath("/hr/recruitment");
}

export async function sendCompanyMailboxSetupAction(formData: FormData) {
  const auth = await requirePermission("user.invite");
  const input = z.object({ employeeId: z.string().cuid(), companyEmail: z.string().trim().email().max(180), loginUrl: z.string().trim().url().max(2048), secureSetupLink: z.string().trim().url().max(2048), instructions: z.string().trim().min(5).max(1000) }).parse(Object.fromEntries(formData));
  await createCompanyMailboxSetup({ ...input, organizationId: auth.user.organizationId, actorUserId: auth.user.id });
  revalidatePath(`/hr/recruitment/${z.string().cuid().parse(formData.get("applicationId"))}/access`);
}

export async function confirmCompanyMailboxAccessAction(formData: FormData) {
  const auth = await requirePermission("employee.update");
  const input = z.object({ applicationId: z.string().cuid(), employeeId: z.string().cuid(), confirmed: z.literal("yes") }).parse(Object.fromEntries(formData));
  await confirmCompanyMailboxAccess({ organizationId: auth.user.organizationId, actorUserId: auth.user.id, employeeId: input.employeeId, confirmed: true });
  revalidatePath(`/hr/recruitment/${input.applicationId}/access`);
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
