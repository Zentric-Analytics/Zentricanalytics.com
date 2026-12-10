"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";
import { prisma } from "@/lib/prisma";
import { changeOfferAmendment, draftOfferAmendment, OfferAmendmentError } from "@/lib/hr/recruitment/offer-amendments";
import { recordScreeningWaiver } from "@/lib/hr/recruitment/screening-waivers";
import { reconcileScreeningProgress } from "@/lib/hr/recruitment/screening-progress";
import type { RecruitmentActionState } from "./actions";

const id = z.string().cuid();
const fieldVersion = z.coerce.number().int().positive();

async function withApplication(
  raw: FormData,
  operation: (tx: Prisma.TransactionClient, scope: {
    applicationId: string; organizationId: string; actorUserId: string;
  }) => Promise<unknown>,
  success: string,
): Promise<RecruitmentActionState> {
  const auth = await requireAuthenticatedUser();
  try {
    const applicationId = id.parse(raw.get("applicationId"));
    await prisma.$transaction(tx => operation(tx, { applicationId, organizationId: auth.user.organizationId, actorUserId: auth.user.id }), {
      isolationLevel: "Serializable",
    });
    revalidatePath(`/hr/admin/applications/${applicationId}`);
    revalidatePath(`/admin/applications/${applicationId}`);
    revalidatePath("/track/portal");
    return { status: "success", message: success };
  } catch (error) {
    // Domain reasons are actionable. ORM details and submitted values stay out of UI.
    if (error instanceof OfferAmendmentError || (error instanceof Error && error.constructor === Error)) return { status: "error", message: error.message };
    return { status: "error", message: "The action could not be saved. Check the current authority, supporting evidence and revision." };
  }
}

export async function screeningWaiverAction(_state: RecruitmentActionState, form: FormData) {
  return withApplication(form, async (tx, scope) => {
    const input = z.object({
      activityKind: z.enum(["INTERVIEW", "ASSESSMENT"]), activityId: id, expectedVersion: fieldVersion,
      policyId: id, evidenceNoteId: id, outcome: z.enum(["APPROVED", "REJECTED"]), reason: z.string().trim().min(3).max(1000),
    }).parse(Object.fromEntries(form));
    await recordScreeningWaiver(tx, { ...scope, ...input });
    await reconcileScreeningProgress(tx, scope);
  }, "The exact screening waiver decision is recorded.");
}

function amendmentChange(fields: Record<string, FormDataEntryValue>) {
  return {
    category: fields.category, salary: fields.salary, currency: fields.currency, workMode: fields.workMode, text: fields.text,
    start: { kind: fields.startKind, date: fields.startDate, time: fields.startTime || undefined },
  };
}

export async function draftAmendmentAction(_state: RecruitmentActionState, form: FormData) {
  return withApplication(form, async (tx, scope) => {
    const fields = Object.fromEntries(form);
    const input = z.object({
      baseOfferVersionId: id, expiresAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).transform(value => new Date(`${value}:00.000Z`)),
      candidateSummary: z.string().trim().min(3).max(1000), internalReason: z.string().trim().min(3).max(1000),
    }).parse(fields);
    await draftOfferAmendment(tx, { ...scope, ...input, change: amendmentChange(fields) });
  }, "The proposed amendment is saved for independent review. The accepted offer is unchanged.");
}

export async function reviewAmendmentAction(_state: RecruitmentActionState, form: FormData) {
  return withApplication(form, async (tx, scope) => {
    const input = z.object({ amendmentId: id, expectedVersion: fieldVersion, operation: z.enum(["SUBMIT", "APPROVE", "REJECT", "ISSUE"]) }).parse(Object.fromEntries(form));
    await changeOfferAmendment(tx, { ...scope, ...input });
  }, "Amendment action recorded. Current terms change only after candidate acceptance.");
}
