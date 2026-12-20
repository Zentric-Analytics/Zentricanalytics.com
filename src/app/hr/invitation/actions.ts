"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { consumeHrInvitation, HrInvitationAcceptanceError } from "@/lib/hr/auth/invitations";
import { invitationFormSchema } from "@/lib/hr/auth/invitation-form";
import { createHrSession } from "@/lib/hr/auth/session";

export async function acceptInvitationAction(formData: FormData) {
  const jar = await cookies();
  const token = jar.get("za_hr_invitation")?.value;
  const parsed = invitationFormSchema.safeParse(Object.fromEntries(formData));
  if (!token) redirect("/hr/invitation?error=invalid");
  if (!parsed.success) redirect("/hr/invitation?error=password_policy");
  let user;
  try { user = await consumeHrInvitation(token, parsed.data.password); }
  catch (error) {
    if (error instanceof HrInvitationAcceptanceError) {
      if (error.code === "PASSWORD_POLICY") redirect("/hr/invitation?error=password_policy");
      const reason = error.code === "EXPIRED" ? "expired" : error.code === "REVOKED" ? "revoked" : error.code === "CONSUMED" ? "consumed" : error.code === "RESTRICTED" ? "restricted" : "invalid";
      redirect(`/hr/invitation?error=${reason}`);
    }
    redirect("/hr/invitation?error=internal");
  }
  jar.delete("za_hr_invitation");
  try { await createHrSession(user.id); }
  catch { redirect("/hr/invitation?error=setup_accepted"); }
  redirect("/hr/security?onboarding=invitation");
}
