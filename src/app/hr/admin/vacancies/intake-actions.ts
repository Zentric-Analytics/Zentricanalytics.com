"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/hr/permissions/authorize";
import { prisma } from "@/lib/prisma";
import { approveReviewedStagingIntake } from "@/lib/hr/recruitment/staging-reviewed-intake";

export type StagingIntakeActionState = { status: "idle" | "success" | "error"; message?: string };

export async function approveStagingIntakeAction(_state: StagingIntakeActionState, form: FormData): Promise<StagingIntakeActionState> {
  const auth = await requirePermission("vacancy.publish");
  if (form.get("approve") !== "on") return { status: "error", message: "Confirm the intake policy before approving." };
  try {
    await prisma.$transaction(tx => approveReviewedStagingIntake(tx, {
      organizationId: auth.user.organizationId, actorUserId: auth.user.id,
    }), { isolationLevel: "Serializable" });
  } catch {
    return { status: "error", message: "Approval blocked. Check the configured company owner, MFA, staging email safety settings, and any conflicting policy." };
  }
  revalidatePath("/hr/admin/vacancies");
  revalidatePath("/careers");
  return { status: "success", message: "Staging email verification approved. Candidates can request their own one-time code on the Careers application page." };
}

