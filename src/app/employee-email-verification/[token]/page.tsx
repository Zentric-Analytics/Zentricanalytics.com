import { prisma } from "@/lib/prisma";
import { hashOpaqueToken } from "@/lib/hr/auth/crypto";
import { VerificationForm } from "./VerificationForm";

export const metadata = { title: "Verify email ownership", referrer: "no-referrer" };
export const dynamic = "force-dynamic";

export default async function EmployeeEmailVerificationPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const safeToken = /^[A-Za-z0-9_-]{40,64}$/.test(token) ? token : "";
  const verification = safeToken ? await prisma.hrEmployeePersonalEmailVerification.findUnique({
    where: { tokenHash: hashOpaqueToken(safeToken) }, select: { status: true, expiresAt: true, verifiedAt: true, revokedAt: true },
  }) : null;
  const active = Boolean(verification && verification.status === "ACTIVE" && !verification.revokedAt && !verification.verifiedAt && verification.expiresAt > new Date());
  const alreadyVerified = Boolean(verification?.status === "VERIFIED" && verification.verifiedAt);
  return <main className="min-h-screen bg-slate-100 px-4 py-16"><section className="mx-auto max-w-lg rounded-2xl bg-white p-7 shadow-sm">
    <p className="text-sm font-semibold text-sky-800">Zentric Analytics · Employee onboarding</p>
    <h1 className="mt-2 text-2xl font-bold">Verify personal email ownership</h1>
    <p className="mt-3 text-slate-700">Enter the one-time code sent to the existing personal email address. This verifies mailbox control only; it does not change identity or employment records.</p>
    {alreadyVerified ? <p role="status" className="mt-6 rounded bg-green-50 p-4">This email address has already been verified. Authorized HR can continue onboarding from Employee Account Setup.</p>
      : <VerificationForm token={safeToken} active={active} />}
  </section></main>;
}
