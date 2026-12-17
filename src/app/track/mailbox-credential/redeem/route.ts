import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { candidateSessionToken } from "@/lib/candidate-session";
import { hashOpaqueToken, unsealHrCredential } from "@/lib/hr/auth/crypto";
import { sha256 } from "@/lib/security";
import { employeePersonalEmailDigest } from "@/lib/hr/recruitment/employee-personal-email-verification";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function response(status: number, body: Record<string, unknown>) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store, private", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" } });
}

export async function POST(request: Request) {
  const requestOrigin = request.headers.get("origin");
  if (!requestOrigin || requestOrigin !== new URL(request.url).origin) return response(403, { error: "The secure retrieval request must come from this site." });
  const session = await candidateSessionToken();
  if (!session) return response(401, { error: "Sign in to the candidate portal with your verified personal email, then reopen this message." });
  let handoff: unknown;
  try { handoff = (await request.json()).handoff; } catch { return response(400, { error: "The secure retrieval request is invalid." }); }
  if (typeof handoff !== "string" || !/^[A-Za-z0-9_-]{40,}$/.test(handoff)) return response(400, { error: "The secure retrieval link is invalid or expired." });
  const access = await prisma.applicationAccessCode.findFirst({ where: { verifiedSessionTokenHash: sha256(session), sessionExpiresAt: { gt: new Date() }, application: { deletedAt: null } },
    select: { applicationId: true, application: { select: { organizationId: true, applicant: { select: { email: true } } } } } });
  if (!access) return response(401, { error: "Sign in to the candidate portal with your verified personal email, then reopen this message." });
  const row = await prisma.hrMailboxCredentialHandoff.findFirst({ where: { organizationId: access.application.organizationId ?? undefined,
    applicationId: access.applicationId, tokenHash: hashOpaqueToken(handoff) }, select: { id: true } });
  if (!row) return response(410, { error: "This retrieval link has expired or has already been used. Ask HR to issue a new one." });

  try {
    const secret = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "HrMailboxCredentialHandoff" WHERE id = ${row.id} FOR UPDATE`;
      const current = await tx.hrMailboxCredentialHandoff.findUnique({ where: { id: row.id } });
      if (!current || current.consumedAt || current.revokedAt || !current.credentialEnvelope || current.expiresAt <= new Date() ||
          current.tokenHash !== hashOpaqueToken(handoff) || current.applicationId !== access.applicationId ||
          current.recipientEmailDigest !== employeePersonalEmailDigest(access.application.applicant.email)) throw new Error("UNAVAILABLE");
      const employee = await tx.hrEmployee.findFirst({ where: { id: current.employeeId, organizationId: current.organizationId, recruitmentApplicationId: current.applicationId }, select: { mailboxSetupRevision: true } });
      if (!employee || employee.mailboxSetupRevision !== current.mailboxSetupRevision) throw new Error("UNAVAILABLE");
      const notice = await tx.hrEmailOutbox.findFirst({ where: { organizationId: current.organizationId, template: "hr-mailbox-welcome",
        AND: [{ payload: { path: ["employeeId"], equals: current.employeeId } }, { payload: { path: ["applicationId"], equals: current.applicationId } },
          { payload: { path: ["setupRevision"], equals: current.mailboxSetupRevision } }],
        status: { in: ["PROVIDER_ACCEPTED", "DELIVERY_UNCONFIRMED", "DELAYED", "DELIVERED"] } }, select: { id: true } });
      if (!notice) throw new Error("UNAVAILABLE");
      const plaintext = unsealHrCredential(current.credentialEnvelope);
      await tx.hrMailboxCredentialHandoff.update({ where: { id: current.id }, data: { credentialEnvelope: null, consumedAt: new Date() } });
      return plaintext;
    }, { isolationLevel: "Serializable" });
    return response(200, { temporaryCredential: secret });
  } catch {
    return response(410, { error: "This retrieval link has expired or has already been used. Ask HR to issue a new one." });
  }
}
