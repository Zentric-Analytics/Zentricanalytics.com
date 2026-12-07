"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";
import { FinalHiringBlocked, manageFinalHiringDelegate, recordCompanyHiringApproval } from "@/lib/hr/recruitment/final-hiring";
import { prisma } from "@/lib/prisma";

const formSchema = z.discriminatedUnion("intent", [
  z.object({ intent: z.literal("approve"), expectedDigest: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.object({ intent: z.literal("appoint"), delegateUserId: z.string().cuid(), expiresAt: z.iso.datetime({ offset: true }) }),
  z.object({ intent: z.literal("revoke"), grantId: z.string().cuid() }),
]);

export async function companyHiringAction(applicationId: string, formData: FormData) {
  const auth = await requireAuthenticatedUser();
  const actor = { organizationId: auth.user.organizationId, applicationId: z.string().cuid().parse(applicationId), actorUserId: auth.user.id };
  const input = formSchema.safeParse(Object.fromEntries(formData));
  const href = `/hr/recruitment/${actor.applicationId}/final-hiring`;
  if (!input.success) redirect(`${href}?result=invalid`);
  let result = "recorded";
  try {
    await prisma.$transaction((tx) => {
      const command = input.data;
      if (command.intent === "approve") return recordCompanyHiringApproval(tx, actor, command.expectedDigest).then(() => undefined);
      return manageFinalHiringDelegate(tx, actor, command.intent === "appoint"
        ? { delegateUserId: command.delegateUserId, expiresAt: new Date(command.expiresAt) }
        : { revokeId: command.grantId });
    }, { isolationLevel: "Serializable" });
  } catch (error) {
    result = error instanceof FinalHiringBlocked ? "blocked" : "failed";
  }
  redirect(`${href}?result=${result}`);
}
