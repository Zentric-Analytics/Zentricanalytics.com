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
  if (data.get("operation") === "DOCUMENT" && data.get("decision") !== "VERIFIED" && !String(data.get("reason") ?? "").trim()) {
    errors.reason = "Give a reason for rejecting this document or requesting a replacement.";
  }
  const expiry = data.get("evidenceExpiryUtc");
  if (expiry && (!z.iso.datetime().safeParse(expiry).success || Date.parse(String(expiry)) <= Date.now())) {
    errors.evidenceExpiryUtc = "Enter a future UTC expiry in the format YYYY-MM-DDTHH:mm:ssZ.";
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
  const submit = useRecruitmentSubmit(action, pending, state);
  return <RecruitmentForm action={action} className={className} aria-busy={pending}
    validate={validate} onSubmit={submit} onReset={() => setVerifying(false)}>
    {children}
    {requirement && <>
      <label className="block text-sm">Requirement status
        <select className="input w-full" name="to" onChange={event => setVerifying(event.currentTarget.value === "VERIFIED")}>
          <option>PENDING_SUBMISSION</option><option>SUBMITTED</option><option>UNDER_REVIEW</option>
          {requirement === "RIGHT_TO_WORK" && <option>VERIFIED</option>}
          <option>REJECTED</option>
        </select>
      </label>
      {requirement === "IDENTITY" && <p className="text-sm">Verify identity against the current document in Stage 2.</p>}
      <fieldset disabled={!verifying} hidden={!verifying} className="space-y-2">
        <label className="block text-sm">Exact document supporting the verification
          <select className="input w-full" name="documentReviewId" required>
            <option value="">Select the reviewed evidence</option>{evidenceOptions}
          </select>
        </label>
        <label className="block text-sm"><input type="checkbox" name="qualifiedReviewer" required /> I am qualified to make this verification and have applied the requirements relevant to this case.</label>
        <label className="block text-sm">Expiry in UTC, if applicable<input className="input w-full" name="evidenceExpiryUtc" placeholder="2027-12-31T17:00:00Z" /></label>
      </fieldset>
      <label className="block text-sm">Applicable requirements and verification basis
        <input className="input w-full" name="reason" minLength={verifying ? 10 : 3} maxLength={1000} required />
      </label>
    </>}
    <button className="btn btn-secondary" disabled={pending}>{pending ? "Working…" : label}</button>
    <p className={`text-sm ${state.status === "error" ? "text-red-700" : "text-emerald-700"}`} role={state.status === "error" ? "alert" : "status"} aria-live="polite">{state.message}</p>
  </RecruitmentForm>;
}
