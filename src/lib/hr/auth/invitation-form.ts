import { z } from "zod";

export const INVITATION_PASSWORD_MIN = 12;
export const INVITATION_PASSWORD_MAX = 128;
export const invitationFormSchema = z.object({
  password: z.string().min(INVITATION_PASSWORD_MIN).max(INVITATION_PASSWORD_MAX),
  confirmPassword: z.string(),
}).refine((data) => data.password === data.confirmPassword);

export function invitationErrorMessage(error?: string) {
  if (error === "password_policy" || error === "password-policy") {
    return `Use ${INVITATION_PASSWORD_MIN} to ${INVITATION_PASSWORD_MAX} characters. Both passwords must match. Please try again.`;
  }
  if (error === "expired") return "This invitation expired. Ask authorized HR to issue a new invitation if your account is still eligible.";
  if (error === "revoked") return "This invitation was replaced or withdrawn. Use the latest invitation from HR.";
  if (error === "consumed" || error === "setup_accepted") return "Your password was already established. Sign in or use Forgot Password, then complete MFA setup.";
  if (error === "restricted") return "This account is restricted or needs authorized HR review. Contact HR; no account security was changed.";
  if (error === "internal") return "The invitation could not be completed. If you already submitted your password, try signing in or password recovery.";
  return error ? "This invitation is invalid. Check that you are using the latest link supplied by HR." : null;
}
