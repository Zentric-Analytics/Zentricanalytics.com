"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { candidateSessionToken } from "@/lib/candidate-session";
import { sha256 } from "@/lib/security";
import { prisma } from "@/lib/prisma";
import { decideOfferAmendment, OfferAmendmentError } from "@/lib/hr/recruitment/offer-amendments";
import { lockApplicationForOfferDecision } from "@/lib/hr/recruitment/offers";

export async function submitOfferAmendmentDecision(form: FormData) {
  const parsed = z.object({
    amendmentId: z.string().cuid(), proposedOfferVersionId: z.string().cuid(),
    expectedVersion: z.coerce.number().int().positive(), decision: z.enum(["ACCEPT", "DECLINE"]),
    confirmation: z.literal("on"), candidateDecisionNote: z.string().trim().max(1000).optional(),
  }).safeParse(Object.fromEntries(form));
  if (!parsed.success) redirect("/track/portal?stage=4&error=amendment_validation");
  const session = await candidateSessionToken();
  if (!session) redirect("/track?verified=0");
  let result: "ACCEPTED" | "DECLINED";
  try {
    result = await prisma.$transaction(async (tx) => {
      const where = { verifiedSessionTokenHash: sha256(session), sessionExpiresAt: { gt: new Date() } };
      const initial = await tx.applicationAccessCode.findFirst({ where: { ...where, application: { deletedAt: null } },
        include: { application: { select: { organizationId: true, id: true, applicantId: true } } } });
      const application = initial?.application;
      if (!initial || !application?.organizationId) throw new Error("The verified candidate session is no longer active.");
      await lockApplicationForOfferDecision(tx, application.organizationId, application.id);
      await tx.$queryRaw`SELECT id FROM "ApplicationAccessCode" WHERE id = ${initial.id} AND "applicationId" = ${application.id} FOR SHARE`;
      const current = await tx.applicationAccessCode.findFirst({ where: { ...where, id: initial.id, applicationId: application.id, sessionExpiresAt: { gt: new Date() } } });
      if (!current) throw new Error("The verified candidate session is no longer active.");
      return decideOfferAmendment(tx, { ...parsed.data, organizationId: application.organizationId,
        applicationId: application.id, applicantId: application.applicantId });
    }, { isolationLevel: "Serializable" });
  } catch (error) {
    const key = error instanceof OfferAmendmentError ? "amendment_held" : "amendment_not_saved";
    redirect(`/track/portal?stage=4&error=${key}`);
  }
  redirect(`/track/portal?stage=4&success=amendment_${result.toLowerCase()}`);
}
