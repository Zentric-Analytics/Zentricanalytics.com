"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requirePermission } from "@/lib/hr/permissions/authorize";
import {
  reassignHandoverOwner,
  reviewRecruitmentDocument,
  transitionHandover,
  updateRecruitmentRequirement,
} from "@/lib/hr/recruitment/handover";
import { confirmApplicantDocumentInspection, DocumentInspectionBlocked } from "@/lib/hr/recruitment/document-inspection";
import { RecruitmentDocumentInspectionError, documentInspectionIssueMessage } from "@/lib/hr/recruitment/document-inspection-readiness";
import { HandoverEvidenceBlocked } from "@/lib/hr/recruitment/verification-evidence";
import { prisma } from "@/lib/prisma";

export type HandoverActionState = { status: "idle" | "success" | "error"; message?: string };
const safeHandoverMessages = new Set([
  "A reason is required when a document is not verified.",
  "A newer document version was submitted. Review the latest version.",
  "Handover changed concurrently. Reload and try again.",
  "This workflow has no approved verification waiver policy.",
  "Identity must be formally verified against the current Stage 2 document in the Stage 2 identity review.",
  "Requirement changed concurrently. Reload and try again.",
  "Assign a vacancy before reassigning HR.",
  "Only the vacancy creator or primary administrator may reassign responsible HR.",
  "Handover changed concurrently. Reload and try again.",
  "Add candidate-facing instructions describing the evidence requested or correction needed.",
]);
const fail = (error: unknown): HandoverActionState => ({ status: "error", message:
  error instanceof RecruitmentDocumentInspectionError ? documentInspectionIssueMessage(error.issue)
    : error instanceof DocumentInspectionBlocked || error instanceof HandoverEvidenceBlocked ? error.message
      : error instanceof Error && safeHandoverMessages.has(error.message) ? error.message
        : "The handover action could not be completed. Reload the current record, confirm your role and required fields, then retry. No change was made." });

export async function handoverAction(
  _state: HandoverActionState,
  formData: FormData,
): Promise<HandoverActionState> {
  let successMessage = "Handover workflow updated.";
  try {
    const operation = z.enum(["TRANSITION", "REQUIREMENT", "DOCUMENT", "INSPECT", "REASSIGN"]).parse(formData.get("operation"));
    const handoverId = z.string().cuid().parse(formData.get("handoverId"));
    if (operation === "TRANSITION") {
      const input = z.object({
        expectedVersion: z.coerce.number().int().positive(),
        to: z.enum(["IN_REVIEW", "INFORMATION_REQUESTED", "RETURNED_TO_HIRING_TEAM", "APPROVED", "CANCELLED"]),
        reason: z.string().trim().min(3).max(1000),
      }).parse(Object.fromEntries(formData));
      const permission = input.to === "APPROVED" ? "handover.approve" : input.to === "CANCELLED" ? "handover.cancel" : input.to === "RETURNED_TO_HIRING_TEAM" ? "handover.return" : input.to === "INFORMATION_REQUESTED" ? "handover.request_information" : "handover.review";
      const auth = await requirePermission(permission);
      await prisma.$transaction((tx) => transitionHandover(tx, {
        ...input, handoverId, organizationId: auth.user.organizationId, actorUserId: auth.user.id,
      }), { isolationLevel: "Serializable" });
      successMessage = "The handover status was updated.";
    } else if (operation === "REQUIREMENT") {
      const input = z.object({
        requirementId: z.string().cuid(),
        expectedVersion: z.coerce.number().int().positive(),
        to: z.enum(["PENDING_SUBMISSION", "SUBMITTED", "UNDER_REVIEW", "VERIFIED", "REJECTED"]),
        reason: z.string().trim().min(3).max(1000),
        documentReviewId: z.string().cuid().optional().or(z.literal("")),
        qualifiedReviewer: z.literal("on").optional(),
        evidenceExpiryUtc: z.iso.date().optional().or(z.literal("")),
        candidateInstructions: z.string().trim().max(1000).optional().or(z.literal("")),
      }).parse(Object.fromEntries(formData));
      if (input.to === "PENDING_SUBMISSION" || input.to === "REJECTED") {
        if (!input.candidateInstructions?.trim()) throw new Error("Add candidate-facing instructions describing the evidence requested or correction needed.");
      }
      const auth = await requirePermission("handover.review");
      await prisma.$transaction(async (tx) => {
        await tx.hrRecruitmentRequirement.findFirstOrThrow({ where: { id: input.requirementId, handoverId, handover: { organizationId: auth.user.organizationId } } });
        return updateRecruitmentRequirement(tx, {
        ...input, organizationId: auth.user.organizationId, actorUserId: auth.user.id,
        qualifiedReviewer: input.qualifiedReviewer === "on",
        evidenceExpiresAt: input.evidenceExpiryUtc ? new Date(`${input.evidenceExpiryUtc}T23:59:59.999Z`) : undefined,
      }); }, { isolationLevel: "Serializable" });
      successMessage = "The requirement decision and candidate instructions were saved.";
    } else if (operation === "INSPECT") {
      const input = z.object({
        uploadedDocumentId: z.string().cuid(), documentVersion: z.coerce.number().int().positive(),
        confirmation: z.literal("on"),
      }).parse(Object.fromEntries(formData));
      const auth = await requirePermission("document.verify");
      await prisma.$transaction((tx) => confirmApplicantDocumentInspection(tx, {
        uploadedDocumentId: input.uploadedDocumentId, documentVersion: input.documentVersion, handoverId,
        organizationId: auth.user.organizationId, actorUserId: auth.user.id,
      }), { isolationLevel: "Serializable" });
      successMessage = "Inspection of the exact current document version was recorded.";
    } else if (operation === "DOCUMENT") {
      const input = z.object({
        uploadedDocumentId: z.string().cuid(),
        documentVersion: z.coerce.number().int().positive(),
        decision: z.enum(["VERIFIED", "REJECTED", "REPLACEMENT_REQUESTED"]),
        reason: z.string().trim().max(1000).optional(),
      }).parse(Object.fromEntries(formData));
      const permission = input.decision === "VERIFIED" ? "document.verify" : input.decision === "REJECTED" ? "document.reject" : "document.request_replacement";
      const auth = await requirePermission(permission);
      await prisma.$transaction((tx) => reviewRecruitmentDocument(tx, {
        ...input, handoverId, reviewScope: "HR", organizationId: auth.user.organizationId, actorUserId: auth.user.id,
      }), { isolationLevel: "Serializable" });
      successMessage = input.decision === "VERIFIED" ? "The exact document version was verified." : input.decision === "REJECTED" ? "The document was rejected with the recorded reason." : "A governed replacement request was recorded.";
    } else if (operation === "REASSIGN") {
      const input = z.object({
        ownerUserId: z.string().cuid(),
        expectedVersion: z.coerce.number().int().positive(),
        reason: z.string().trim().min(3).max(1000),
      }).parse(Object.fromEntries(formData));
      const auth = await requirePermission("handover.review");
      await prisma.$transaction((tx) => reassignHandoverOwner(tx, {
        ...input, handoverId, organizationId: auth.user.organizationId, actorUserId: auth.user.id,
      }), { isolationLevel: "Serializable" });
      successMessage = "The responsible HR owner was reassigned.";
    }
    revalidatePath(`/hr/admin/handovers/${handoverId}`);
    revalidatePath("/hr/admin/recruitment");
    return { status: "success", message: successMessage };
  } catch (error) {
    return fail(error);
  }
}
