"use server";

import { headers } from "next/headers";
import { checkRateLimit } from "@/lib/rate-limit";
import { sha256 } from "@/lib/security";
import { verifyEmployeePersonalEmail } from "@/lib/hr/recruitment/employee-personal-email-verification";

export type VerificationFormState = { message: string; verified: boolean };
export async function verifyEmployeePersonalEmailAction(_previous: VerificationFormState, formData: FormData): Promise<VerificationFormState> {
  const token = typeof formData.get("token") === "string" ? String(formData.get("token")) : "";
  const code = typeof formData.get("code") === "string" ? String(formData.get("code")).trim() : "";
  const ip = sha256((await headers()).get("x-forwarded-for") ?? "unknown");
  try {
    const ipLimit = await checkRateLimit({ scope: "employee-personal-email-verification-ip", key: ip, limit: 20, windowMs: 60 * 60 * 1000 });
    const challengeLimit = await checkRateLimit({ scope: "employee-personal-email-verification-token", key: sha256(token), limit: 5, windowMs: 60 * 60 * 1000 });
    if (!ipLimit.allowed || !challengeLimit.allowed) return { message: "Too many verification attempts. Ask authorized HR to issue a new code after the cooldown.", verified: false };
    await verifyEmployeePersonalEmail(token, code);
    return { message: "Email ownership verified. Authorized HR can now continue company mailbox setup in the existing Employee Account Setup workspace.", verified: true };
  } catch (error) {
    const details = error instanceof Error && /^(This verification link|Too many verification attempts|Too many incorrect codes|That code is not correct|The employee contact or hiring status changed|The current staging recipient policy|Verification changed while being submitted)/.test(error.message)
      ? error.message : "Verification could not be completed. Ask authorized HR to review the setup workspace and issue a new code if needed.";
    return { message: details, verified: false };
  }
}
