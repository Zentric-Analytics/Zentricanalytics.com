"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { isDatabaseConfigured, prisma } from "@/lib/prisma";
import { beginHrLogin, completeHrMfaLogin, GENERIC_LOGIN_ERROR } from "@/lib/hr/auth/login";
import { sealHrCredential, unsealHrCredential } from "@/lib/hr/auth/crypto";
import { createHrSession } from "@/lib/hr/auth/session";
import { sha256 } from "@/lib/security";
import { evaluateOwnEmployeeActivation } from "@/lib/hr/recruitment/activation-runner";

const credentialsSchema = z.object({ email: z.string().email().max(180), password: z.string().min(1).max(256) });
const mfaSchema = z.object({ code: z.string().trim().regex(/^\d{6}$/) });
const CHALLENGE_COOKIE = "za_hr_mfa_challenge"; const CHALLENGE_TTL = 5 * 60;
const challengeCookieOptions = { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/hr/login" } as const;
type Challenge = { organizationId: string; userId: string; emailHash: string; ipHash: string; expiresAt: number };
async function requestContext() { const requestHeaders = await headers(); const ip = requestHeaders.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown"; return { requestHeaders, ip }; }
function expireChallenge(jar: Awaited<ReturnType<typeof cookies>>) {
  jar.set(CHALLENGE_COOKIE, "", { ...challengeCookieOptions, expires: new Date(0), maxAge: 0 });
}

export async function hrLoginAction(formData: FormData) {
  const parsed = credentialsSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success || !isDatabaseConfigured()) redirect(`/hr/login?error=${encodeURIComponent(GENERIC_LOGIN_ERROR)}`);
  const organization = await prisma.hrOrganization.findUnique({ where: { slug: "zentric-analytics" }, select: { id: true } });
  if (!organization) redirect(`/hr/login?error=${encodeURIComponent(GENERIC_LOGIN_ERROR)}`);
  const { requestHeaders, ip } = await requestContext();
  const result = await beginHrLogin(organization.id, parsed.data.email, parsed.data.password, ip);
  if (!result) redirect(`/hr/login?error=${encodeURIComponent(GENERIC_LOGIN_ERROR)}`);
  if (result.status === "MFA_REQUIRED") {
    const challenge: Challenge = { organizationId: organization.id, userId: result.userId, emailHash: result.emailHash, ipHash: sha256(ip), expiresAt: Date.now() + CHALLENGE_TTL * 1000 };
    (await cookies()).set(CHALLENGE_COOKIE, sealHrCredential(JSON.stringify(challenge)), { ...challengeCookieOptions, maxAge: CHALLENGE_TTL });
    redirect("/hr/login/authenticator");
  }
  await createHrSession(result.user.id, { ipHash: sha256(ip), userAgent: requestHeaders.get("user-agent")?.slice(0, 500) });
  await evaluateOwnEmployeeActivation(result.user.organizationId, result.user.id);
  redirect("/hr");
}

export async function hrMfaAction(formData: FormData) {
  const parsed = mfaSchema.safeParse(Object.fromEntries(formData)); const jar = await cookies(); const envelope = jar.get(CHALLENGE_COOKIE)?.value;
  if (!parsed.success || !envelope) redirect("/hr/login/authenticator?error=Invalid+authenticator+code.");
  let challenge: Challenge;
  try { challenge = JSON.parse(unsealHrCredential(envelope)); } catch {
    expireChallenge(jar);
    redirect("/hr/login?error=Your+sign-in+attempt+expired.");
  }
  const { requestHeaders, ip } = await requestContext();
  if (challenge.expiresAt <= Date.now() || challenge.ipHash !== sha256(ip)) { expireChallenge(jar); redirect("/hr/login?error=Your+sign-in+attempt+expired."); }
  const user = await completeHrMfaLogin(challenge.organizationId, challenge.userId, challenge.emailHash, parsed.data.code, ip);
  if (!user) redirect("/hr/login/authenticator?error=Invalid+authenticator+code.");
  expireChallenge(jar); await createHrSession(user.id, { ipHash: sha256(ip), userAgent: requestHeaders.get("user-agent")?.slice(0, 500) });
  await evaluateOwnEmployeeActivation(user.organizationId, user.id);
  redirect("/hr");
}

export async function cancelHrMfaAction() { expireChallenge(await cookies()); redirect("/hr/login"); }
