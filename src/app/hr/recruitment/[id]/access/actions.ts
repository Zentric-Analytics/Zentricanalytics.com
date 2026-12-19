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
import { initiateEmployeePersonalEmailVerification } from "@/lib/hr/recruitment/employee-personal-email-verification";
import { checkRateLimit } from "@/lib/rate-limit";
import { sha256 } from "@/lib/security";
import { headers } from "next/headers";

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
  try {
    const outcome = await prisma.$transaction(tx => reconcileRecruitmentEmployment(tx, {
      organizationId: auth.user.organizationId, actorUserId: auth.user.id, applicationId,
    }), { isolationLevel: "Serializable" });
    revalidatePath(`/hr/recruitment/${applicationId}/access`);
    revalidatePath("/hr/employee/profile");
    revalidatePath("/hr/admin/employees", "layout");
    redirect(`/hr/recruitment/${applicationId}/access?employment=${outcome.status === "RECONCILED" ? "reconciled" : "current"}`);
  } catch (error) {
    if (error && typeof error === "object" && "digest" in error) throw error;
    const message = error instanceof Error && /^(An approved, accepted offer version|Unsupported accepted employment terms|The accepted Offer lacks|The accepted offer lacks|Existing employment details conflict|Only an unactivated employee|Only the assigned|Only an active assigned|The primary administrator)/.test(error.message)
      ? error.message : "Employment reconciliation could not complete. Check that Stage 8 is approved, the accepted offer is valid, and no unrelated employee record changed. No partial reconciliation was saved.";
    redirect(`/hr/recruitment/${applicationId}/access?employment=blocked&reason=${encodeURIComponent(message.slice(0, 240))}`);
  }
}

export async function sendLinkedInvitationAction(formData: FormData) {
  const auth = await requirePermission("user.invite");
  const input = z.object({ applicationId: z.string().cuid(), employeeId: z.string().cuid(), replaceInvitationId: z.string().cuid().optional() }).safeParse(Object.fromEntries(formData));
  if (!input.success) redirect("/hr/recruitment?invitation=invalid");
  const back = `/hr/recruitment/${input.data.applicationId}/access`;
  try {
    await createLinkedEmployeeInvitation({ employeeId: input.data.employeeId, ...(input.data.replaceInvitationId ? { replaceInvitationId: input.data.replaceInvitationId } : {}), organizationId: auth.user.organizationId, actorUserId: auth.user.id });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const code = /already set up or is not eligible/.test(message) ? "already_setup" : /belongs to another account|linked account does not match/.test(message) ? "identity_review" : /permission|authority/.test(message) ? "authority" : "failed";
    redirect(`${back}?invitation=${code}`);
  }
  revalidatePath(back);
  redirect(`${back}?invitation=sent`);
}

export async function requestPersonalEmailVerificationAction(formData: FormData) {
  const auth = await requirePermission("user.invite");
  const applicationId = z.string().cuid().parse(formData.get("applicationId"));
  const back = `/hr/recruitment/${applicationId}/access`;
  try {
    const ip = sha256((await headers()).get("x-forwarded-for") ?? "unknown");
    const limit = await checkRateLimit({ scope: "employee-personal-email-verification-request", key: `${auth.user.organizationId}:${applicationId}:${ip}`, limit: 3, windowMs: 24 * 60 * 60 * 1000 });
    if (!limit.allowed) redirect(`${back}?emailVerification=limited`);
    const result = await initiateEmployeePersonalEmailVerification({ organizationId: auth.user.organizationId,
      actorUserId: auth.user.id, applicationId });
    revalidatePath(back);
    redirect(`${back}?emailVerification=sent&expires=${encodeURIComponent(result.expiresAt.toISOString())}`);
  } catch (error) {
    if (error && typeof error === "object" && "digest" in error) throw error;
    const message = error instanceof Error && /^(Only the protected primary administrator|The current staging email recipient policy|The existing applicant email|A linked employee record|Secure email verification is unavailable|The staging application URL|Secure verification requires|The verification request was recorded)/.test(error.message)
      ? error.message : "Email verification could not be requested because a system check failed. Review service health and retry; no ownership proof was recorded.";
    redirect(`${back}?emailVerification=blocked&reason=${encodeURIComponent(message.slice(0, 240))}`);
  }
}

export async function sendCompanyMailboxSetupAction(formData: FormData) {
  const auth = await requirePermission("user.invite");
  const shape = z.object({ applicationId: z.string().cuid(), employeeId: z.string().cuid(), companyEmail: z.string().trim().email().max(180),
    loginUrl: z.string().trim().url().max(2048), setupMode: z.enum(["provider", "temporary"]), secureSetupLink: z.string().trim().max(2048).optional(),
    temporaryCredential: z.string().max(256).optional(), providerRequiresChange: z.literal("yes").optional(), instructions: z.string().trim().min(5).max(1000) }).safeParse(Object.fromEntries(formData));
  const applicationId = z.string().cuid().safeParse(formData.get("applicationId"));
  if (!applicationId.success) redirect("/hr/recruitment");
  if (!shape.success) redirect(`/hr/recruitment/${applicationId.data}/access?mailboxSetup=invalid`);
  try {
    await createCompanyMailboxSetup({ ...shape.data, employeeId: shape.data.employeeId, organizationId: auth.user.organizationId,
      actorUserId: auth.user.id, providerRequiresChange: shape.data.providerRequiresChange === "yes" });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message.toLowerCase() : "";
    const code = /setup link|login url|login host|https/.test(message) ? "link" : /instructions|password|passcode|secret|token/.test(message) ? "instruction" :
      /verified candidate personal email/.test(message) ? "verified" : /already assigned/.test(message) ? "duplicate" : /authority|permission/.test(message) ? "authority" : "failed";
    redirect(`/hr/recruitment/${shape.data.applicationId}/access?mailboxSetup=${code}`);
  }
  revalidatePath(`/hr/recruitment/${shape.data.applicationId}/access`);
  redirect(`/hr/recruitment/${shape.data.applicationId}/access?mailboxSetup=queued`);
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
