"use client";

import { useActionState, useState, type ReactNode } from "react";
import { z } from "zod";
import { RecruitmentForm, type RecruitmentValidator } from "@/components/RecruitmentForm";
import { useRecruitmentSubmit } from "../../useRecruitmentSubmit";
import { handoverAction, type HandoverActionState } from "./actions";

const initialState: HandoverActionState = { status: "idle" };

const validate: RecruitmentValidator = form => {
  const data = new FormData(form);
  const errors: Record<string, string> = {};
  if (data.get("operation") === "REQUIREMENT" && ["PENDING_SUBMISSION", "REJECTED"].includes(String(data.get("to"))) && !String(data.get("candidateInstructions") ?? "").trim()) {
    errors.candidateInstructions = "Add clear candidate-facing evidence instructions.";
  }
  if (data.get("operation") === "DOCUMENT" && data.get("decision") !== "VERIFIED" && !String(data.get("reason") ?? "").trim()) {
    errors.reason = "Give a reason for rejecting this document or requesting a replacement.";
  }
  const expiry = data.get("evidenceExpiryUtc");
  if (expiry && (!z.iso.date().safeParse(expiry).success || Date.parse(`${String(expiry)}T23:59:59.999Z`) <= Date.now())) {
    errors.evidenceExpiryUtc = "Enter a future expiry date.";
  }
  return errors;
};

type Props = {
  children: ReactNode;
  label: string;
  className?: string;
  requirement?: "IDENTITY" | "RIGHT_TO_WORK";
  evidenceOptions?: ReactNode;
};

export function HandoverActionForm({ children, label, className = "space-y-2", requirement, evidenceOptions }: Props) {
  const [state, action, pending] = useActionState(handoverAction, initialState);
  const [verifying, setVerifying] = useState(false);
  const [requestingEvidence, setRequestingEvidence] = useState(false);
  const submit = useRecruitmentSubmit(action, pending, state);
  return <RecruitmentForm action={action} className={className} aria-busy={pending}
    validate={validate} onSubmit={submit} onReset={() => { setVerifying(false); setRequestingEvidence(false); }}>
    {children}
    {requirement && <>
      <label className="block text-sm">Requirement status
        <select className="input w-full" name="to" onChange={event => { setVerifying(event.currentTarget.value === "VERIFIED"); setRequestingEvidence(["PENDING_SUBMISSION", "REJECTED"].includes(event.currentTarget.value)); }}>
          <option value="PENDING_SUBMISSION">Evidence requested</option><option value="SUBMITTED">Submitted</option><option value="UNDER_REVIEW">Under review</option>
          {requirement === "RIGHT_TO_WORK" && <option>VERIFIED</option>}
          <option value="REJECTED">Correction required</option>
        </select>
      </label>
      {requirement === "IDENTITY" && <p className="text-sm">Verify identity against the current document in Stage 2. Identity evidence cannot be marked verified from this form.</p>}
      {requirement === "RIGHT_TO_WORK" && <label className="block text-sm">Candidate-facing evidence instructions (required when requesting evidence or correction)
        <textarea className="input w-full" name="candidateInstructions" maxLength={1000} required={requestingEvidence} placeholder="Describe the case-specific supporting evidence requested. Do not enter legal criteria or sensitive decision notes here." />
      </label>}
      <fieldset disabled={!verifying} hidden={!verifying} className="space-y-2">
        <label className="block text-sm">Exact document supporting the verification
          <select className="input w-full" name="documentReviewId" required>
            <option value="">Select the reviewed evidence</option>{evidenceOptions}
          </select>
        </label>
        <p className="text-xs text-slate-600">Evidence options are limited to current documents you personally inspected and marked verified. The eligibility decision is separate and attributed to this reviewer.</p>
        <label className="block text-sm"><input type="checkbox" name="qualifiedReviewer" required /> I am qualified to make this verification and have applied the requirements relevant to this case.</label>
        <label className="block text-sm">Evidence expiry date, if applicable<input className="input w-full" name="evidenceExpiryUtc" type="date" /></label>
      </fieldset>
      <label className="block text-sm">Applicable requirements and verification basis
        <input className="input w-full" name="reason" minLength={verifying ? 10 : 3} maxLength={1000} required />
      </label>
    </>}
    <button className="btn btn-secondary" disabled={pending}>{pending ? "Working…" : label}</button>
    <p className={`text-sm ${state.status === "error" ? "text-red-700" : "text-emerald-700"}`} role={state.status === "error" ? "alert" : "status"} aria-live="polite">{state.message}</p>
  </RecruitmentForm>;
}
