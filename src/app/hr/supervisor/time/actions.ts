"use server";
import { revalidatePath } from "next/cache";
import { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";
import { transitionTimesheet } from "@/lib/hr/time/commands";

export async function reviewTimesheetAction(formData: FormData) {
  const auth = await requireAuthenticatedUser();
  const decision = String(formData.get("decision"));
  if (decision !== "IN_REVIEW" && decision !== "APPROVED" && decision !== "RETURNED" && decision !== "REJECTED") throw new Error("Choose a valid timesheet review decision.");
  await transitionTimesheet(
    { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: "MANAGER" },
    { timesheetId: String(formData.get("timesheetId")), expectedVersion: Number(formData.get("expectedVersion")), to: decision, requireSupervisorReview: !auth.permissions.has("time.timesheet.approve") },
  );
  revalidatePath("/hr/supervisor/time");
}
