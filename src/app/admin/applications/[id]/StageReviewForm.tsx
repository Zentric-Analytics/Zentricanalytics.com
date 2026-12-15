"use client";

import type { ComponentProps } from "react";
import { RecruitmentForm, type RecruitmentValidator } from "@/components/RecruitmentForm";
import { resolveStage2IdentityExpiry } from "@/lib/hr/recruitment/stage2-identity-expiry";
import { stage8ChecklistDeclarationKeys } from "./Stage8ChecklistControls";

export function StageReviewForm({ review, ...props }: ComponentProps<"form"> & { review: string }) {
  const validate: RecruitmentValidator = (form, submitter) => {
    const action = submitter?.getAttribute("value");
    const data = new FormData(form);
    const errors: Record<string, string> = {};
    if (review === "identity" && action === "VERIFIED") {
      const date = String(data.get("expiryDate") ?? "");
      const noExpiry = data.has("noExpiry");
      try {
        resolveStage2IdentityExpiry("VERIFIED", date, noExpiry);
      } catch (error) {
        errors.expiryDate = (error as Error).message;
        if (date && noExpiry) errors.noExpiry = "Clear this confirmation when you enter an expiry date.";
      }
    }
    if (action === "correction") {
      const instructions = String(data.get("candidateInstructions") ?? "").trim();
      if (review === "Stage 1") {
        if (instructions.length < 3) errors.candidateInstructions = "Describe the correction in at least 3 characters.";
        if (!data.has("correctionFields")) errors.correctionFields = "Select at least one field to correct.";
      }
      if (review === "Stage 2" && instructions.length < 10) {
        errors.candidateInstructions = "Explain the correction to the candidate in at least 10 characters.";
      }
      if (review === "Stage 5" && !instructions) {
        errors.candidateInstructions = "Explain how the candidate should correct the signed response.";
      }
    }
    if (review === "Stage 8" && action === "finalize") {
      for (const name of stage8ChecklistDeclarationKeys) {
        if (!data.has(name)) errors[name] = "Confirm this declaration before final approval.";
      }
    }
    return errors;
  };
  return <RecruitmentForm {...props} validate={validate} />;
}
