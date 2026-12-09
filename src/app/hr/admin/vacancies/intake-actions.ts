"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/hr/permissions/authorize";
import { prisma } from "@/lib/prisma";
import { approveReviewedStagingIntake, issueReviewedStagingCandidateKey } from "@/lib/hr/recruitment/staging-reviewed-intake";

export type StagingIntakeActionState = { status: "idle" | "success" | "error"; message?: string; key?: string; expiresAt?: string };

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
  return { status: "success", message: "Reviewed staging intake approved. Register verified candidates below." };
}

export async function issueStagingCandidateKeyAction(_state: StagingIntakeActionState, form: FormData): Promise<StagingIntakeActionState> {
  const auth = await requirePermission("vacancy.publish");
  if (form.get("verified") !== "on") return { status: "error", message: "Verify candidate identity and mailbox control first." };
  try {
    const result = await prisma.$transaction(tx => issueReviewedStagingCandidateKey(tx, {
      organizationId: auth.user.organizationId, actorUserId: auth.user.id,
    }, { firstName: String(form.get("firstName") ?? ""), lastName: String(form.get("lastName") ?? ""),
      email: String(form.get("email") ?? ""), verified: true }), { isolationLevel: "Serializable" });
    return { status: "success", message: "Share this one-time access key securely with the verified candidate. Reissuing revokes previous keys and intake sessions.", ...result };
  } catch {
    return { status: "error", message: "Key not issued. Check the owner approval, permitted mailbox, and any historical candidate record requiring reconciliation." };
  }
}
