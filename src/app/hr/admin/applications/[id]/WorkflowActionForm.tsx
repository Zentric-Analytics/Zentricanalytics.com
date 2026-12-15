"use client";

import type { ReactNode } from "react";
import { useActionState } from "react";
import { RecruitmentForm, type RecruitmentValidator } from "@/components/RecruitmentForm";
import { interviewLocalTime } from "@/lib/hr/recruitment/interview-time";
import { useRecruitmentSubmit } from "../../useRecruitmentSubmit";
import { draftAmendmentAction, reviewAmendmentAction, screeningWaiverAction } from "./exception-actions";
import {
  createAssessmentWithStateAction,
  evaluateAssessmentWithStateAction,
  feedbackWithStateAction,
  manageInterviewWithStateAction,
  manageOfferWithStateAction,
  scheduleInterviewWithStateAction,
  transitionApplicationWithStateAction,
  reconcileStagesWithStateAction,
  type RecruitmentActionState,
} from "./actions";

const initialState: RecruitmentActionState = { status: "idle" };
const actions = {
  reconcileStages: reconcileStagesWithStateAction,
  transition: transitionApplicationWithStateAction,
  scheduleInterview: scheduleInterviewWithStateAction,
  manageInterview: manageInterviewWithStateAction,
  feedback: feedbackWithStateAction,
  createAssessment: createAssessmentWithStateAction,
  evaluateAssessment: evaluateAssessmentWithStateAction,
  manageOffer: manageOfferWithStateAction,
  screenWaiver: screeningWaiverAction,
  draftAmendment: draftAmendmentAction,
  reviewAmendment: reviewAmendmentAction,
} as const;

function workflowValidation(action: keyof typeof actions): RecruitmentValidator {
  return form => {
    const data = new FormData(form);
    const value = (field: string) => String(data.get(field) ?? "").trim();
    const errors: Record<string, string> = {};
    if (action === "scheduleInterview" || (action === "manageInterview" && value("action") === "RESCHEDULE")) {
      const zone = value("timeZone");
      if (zone) {
        try { new Intl.DateTimeFormat("en", { timeZone: zone }); }
        catch { errors.timeZone = "Enter a valid time zone, such as Africa/Lagos."; }
        if (!errors.timeZone) {
          function instant(field: string) {
            if (!value(field)) return;
            try { return interviewLocalTime(value(field), zone); }
            catch (error) { errors[field] = (error as Error).message; }
          }
          const start = instant("startsAt"), end = instant("endsAt");
          if (start && end && end <= start) errors.endsAt = "Enter an end time after the interview starts.";
        }
      }
      if (data.getAll("participantUserIds").length > 30) errors.participantUserIds = "Select no more than 30 interviewers.";
    }
    if (action === "evaluateAssessment" && value("to") === "COMPLETED") {
      if (!value("score")) errors.score = "Enter a score from 0 to 100 to complete the assessment.";
      if (!value("outcome")) errors.outcome = "Enter an outcome to complete the assessment.";
    }
    if (action === "draftAmendment") {
      if (value("currency") && !/^[a-z]{3}$/i.test(value("currency"))) errors.currency = "Enter a three-letter currency code.";
      if (value("expiresAt") && Date.parse(value("expiresAt") + "Z") <= Date.now()) errors.expiresAt = "Choose a future deadline in UTC.";
    }
    return errors;
  };
}

export function WorkflowActionForm({
  actionName,
  children,
  submitLabel,
  className = "space-y-2",
}: {
  actionName: keyof typeof actions;
  children: ReactNode;
  submitLabel: string;
  className?: string;
}) {
  const [state, formAction, pending] = useActionState(actions[actionName], initialState);
  const submit = useRecruitmentSubmit(formAction, pending, state);
  return (
    <RecruitmentForm action={formAction} className={className} aria-busy={pending}
      validate={workflowValidation(actionName)} serverErrors={state.errors} onSubmit={submit}>
      {children}
      <button className="btn btn-secondary" disabled={pending}>
        {pending ? "Working…" : submitLabel}
      </button>
      <p
        className={`text-sm ${state.status === "error" ? "text-red-700" : "text-emerald-700"}`}
        role={state.status === "error" ? "alert" : "status"}
        aria-live="polite"
      >
        {state.message}
      </p>
    </RecruitmentForm>
  );
}
