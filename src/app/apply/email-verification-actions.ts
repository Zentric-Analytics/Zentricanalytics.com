"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { sha256 } from "@/lib/security";
import { checkRateLimit } from "@/lib/rate-limit";
import { sendCandidateEmailVerificationCode } from "@/lib/email";
import { evaluateCandidateEmailOtpPolicy } from "@/lib/email-runtime-policy.mjs";
import { setCandidateIntakeSession } from "@/lib/candidate-intake-session";
import { currentIntakePolicy, STAGING_EMAIL_OTP } from "@/lib/hr/recruitment/candidate-intake-policy";
import { publicVacancyAvailability } from "@/lib/hr/recruitment/vacancy-intake";
import { createEmailIntakeChallenge, readEmailIntakeChallenge, verifyEmailIntakeChallenge, emailIntakeDetails, EMAIL_OTP_SECONDS } from "@/lib/hr/recruitment/candidate-email-intake";

const COOKIE = "za_intake_email_challenge";
const cookieOptions = { httpOnly: true, secure: true, sameSite: "lax" as const, path: "/apply" };
function field(form: FormData, key: string) { const value = form.get(key); return typeof value === "string" ? value : ""; }
function target(slug: string, status: string) { return "/apply?vacancy=" + encodeURIComponent(slug) + "&emailVerification=" + status; }
async function vacancyFor(slug: string) {
  return prisma.hrVacancy.findFirst({ where: { publicSlug: slug, organization: { slug: "zentric-analytics" } } });
}

export async function requestCandidateEmailCode(form: FormData) {
  const slug = field(form, "vacancySlug").slice(0, 200);
  const parsed = emailIntakeDetails.safeParse({ firstName: field(form, "firstName"), lastName: field(form, "lastName"),
    email: field(form, "email"), consent: field(form, "consent") });
  if (!parsed.success) redirect(target(slug, "invalid"));
  const input = parsed.data;
  const ip = sha256((await headers()).get("x-forwarded-for") ?? "unknown");
  const jar = await cookies();
  // Replace the browser challenge even when the recipient is held. Never reveal
  // which mailboxes or existing applicant identities are registered.
  jar.set(COOKIE, "", { ...cookieOptions, maxAge: 0 });
  try {
    const ipLimit = await checkRateLimit({ scope: "candidate-email-otp-send-ip", key: ip, limit: 10, windowMs: 60 * 60 * 1000 });
    const emailLimit = ipLimit.allowed ? await checkRateLimit({ scope: "candidate-email-otp-send-email", key: input.email, limit: 3, windowMs: 60 * 60 * 1000 }) : null;
    if (emailLimit?.allowed) {
      const vacancy = await vacancyFor(slug);
      if (vacancy && (await publicVacancyAvailability(prisma, vacancy, new Date())).available) {
        const policy = await currentIntakePolicy(prisma, vacancy.organizationId, new Date(), vacancy.id);
        if (policy?.identityMode === STAGING_EMAIL_OTP) {
          if (evaluateCandidateEmailOtpPolicy(process.env, input.email).decision === "ALLOW") {
            // Bound aggregate staging sends even if clients distribute requests over many IPs/mailboxes.
            const globalLimit = await checkRateLimit({ scope: "candidate-email-otp-send-global", key: "staging-candidate-otp", limit: 100, windowMs: 60 * 60 * 1000 });
            if (globalLimit.allowed) {
              const challenge = createEmailIntakeChallenge(input, { organizationId: vacancy.organizationId, vacancyId: vacancy.id, policyId: policy.id });
              const delivery = await sendCandidateEmailVerificationCode(input.email, challenge.code, challenge.nonce);
              if (delivery.status === "sent") jar.set(COOKIE, challenge.envelope, { ...cookieOptions, maxAge: EMAIL_OTP_SECONDS });
            }
          }
        }
      }
    }
  } catch {
    // The response is intentionally uniform for blocked/uncertain delivery.
    // No code or personal information is logged.
  }
  redirect(target(slug, "requested"));
}

export async function verifyCandidateEmailCode(form: FormData) {
  const slug = field(form, "vacancySlug").slice(0, 200);
  const code = field(form, "code").trim();
  const jar = await cookies();
  const envelope = jar.get(COOKIE)?.value ?? "";
  const ip = sha256((await headers()).get("x-forwarded-for") ?? "unknown");
  let verified = false;
  try {
    const ipLimit = await checkRateLimit({ scope: "candidate-email-otp-verify-ip", key: ip, limit: 30, windowMs: 60 * 60 * 1000 });
    const challenge = readEmailIntakeChallenge(envelope);
    if (ipLimit.allowed && challenge) {
      // The challenge and mailbox limits cannot be reset by changing IP or by
      // replaying an old encrypted cookie.
      const challengeLimit = await checkRateLimit({ scope: "candidate-email-otp-verify-challenge", key: challenge.nonce, limit: 5, windowMs: 20 * 60 * 1000 });
      const mailboxLimit = await checkRateLimit({ scope: "candidate-email-otp-verify-email", key: challenge.email, limit: 15, windowMs: 60 * 60 * 1000 });
      if (challengeLimit.allowed && mailboxLimit.allowed) {
        const vacancy = await vacancyFor(slug);
        if (vacancy && /^\d{6}$/.test(code)) {
          const token = await prisma.$transaction(tx => verifyEmailIntakeChallenge(tx, envelope, code,
            { organizationId: vacancy.organizationId, vacancyId: vacancy.id }), { isolationLevel: "ReadCommitted" });
          await setCandidateIntakeSession(token);
          jar.set(COOKIE, "", { ...cookieOptions, maxAge: 0 });
          verified = true;
        }
      } else if (!challengeLimit.allowed) jar.set(COOKIE, "", { ...cookieOptions, maxAge: 0 });
    }
  } catch {
    // Fail closed without disclosing candidate history or internal records.
  }
  redirect(verified ? "/apply?vacancy=" + encodeURIComponent(slug) : target(slug, "unavailable"));
}
