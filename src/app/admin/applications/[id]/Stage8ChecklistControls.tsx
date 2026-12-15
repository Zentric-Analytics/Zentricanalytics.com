"use client";

import { useState } from "react";
import { useFormStatus } from "react-dom";

const declarations = [
  ["stage1ApplicationReviewed", "Stage 1 application reviewed"],
  ["candidateIdentityReviewed", "Candidate identity and contact information reviewed"],
  ["roleConsistencyReviewed", "Role applied/offered is consistent"],
  ["stage3ScreeningApproved", "Stage 3 screening/assessment completed or approved"],
  ["stage4OfferAccepted", "Stage 4 offer accepted"],
  ["stage5AgreementApproved", "Stage 5 employment agreement approved"],
  ["stage6OnboardingApproved", "Stage 6 onboarding form approved"],
  ["onboardingDocumentsReviewed", "Required onboarding documents reviewed"],
  ["emergencyDetailsReviewed", "Emergency/next-of-kin details reviewed"],
  ["stage7AcknowledgementsApproved", "Stage 7 policy/privacy/access acknowledgements approved"],
  ["confidentialityAcknowledgementCompleted", "Confidentiality acknowledgement completed"],
  ["systemAccessAcknowledgementCompleted", "System access/property acknowledgement completed"],
  ["employeeFileReady", "Employee file is ready for HR records"],
  ["startDateReady", "Start date is confirmed or ready for HR scheduling"],
  ["reportingManagerWorkModeReviewed", "Reporting manager/work mode reviewed"],
  ["roleScheduleNotesReviewed", "Any role schedule notes reviewed"],
  ["outstandingConditionsResolved", "Outstanding HR conditions have been resolved or documented"],
  ["finalHrReviewComplete", "Admin confirms final HR review is complete"],
  ["workflowCanBeMarkedHired", "Admin confirms the workflow can be marked completed/hired"],
] as const;
export const stage8ChecklistDeclarationKeys = declarations.map(([name]) => name);

const groups: Record<string, string[]> = {
  "Application review complete": declarations.slice(0, 3).map(([name]) => name),
  "Screening and offer complete": declarations.slice(3, 6).map(([name]) => name),
  "Onboarding complete": declarations.slice(6, 9).map(([name]) => name),
  "Policy and access acknowledgements complete": declarations.slice(9, 12).map(([name]) => name),
  "Employee file readiness": declarations.slice(12, 17).map(([name]) => name),
  "Final HR declaration": declarations.slice(17).map(([name]) => name),
};

function FinalizeButton({ ready, complete, readinessMessage }: { ready: boolean; complete: boolean; readinessMessage?: string }) {
  const { pending } = useFormStatus();
  const reason = !ready ? (readinessMessage ?? "Final hiring readiness is not currently available.") : !complete ? "Confirm every required final HR declaration." : null;
  return <div>
    <button className="btn btn-primary disabled:opacity-50" name="action" value="finalize" disabled={!ready || !complete || pending}>
      {pending ? "Recording final decision…" : "Finalize Stage 8 and mark hired"}
    </button>
    {reason && <p className="mt-2 text-sm font-semibold text-amber-800">{reason}</p>}
  </div>;
}

export function Stage8ChecklistControls({ ready, readinessMessage }: { ready: boolean; readinessMessage?: string }) {
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const remaining = declarations.filter(([name]) => !checked[name]).length;
  return <>
    <div className="grid gap-4 lg:grid-cols-2">
      {Object.entries(groups).map(([group, names]) => <section className="rounded-2xl border border-blue-100 bg-white p-4" key={group}>
        <h4 className="font-bold text-slate-950">{group}</h4>
        <div className="mt-3 space-y-2">{names.map((name) => {
          const declaration = declarations.find(([key]) => key === name)!;
          return <label className="flex gap-2 text-sm font-semibold text-slate-700" key={name}>
            <input
              name={name}
              type="checkbox"
              className="mt-0.5 size-4 shrink-0 self-start"
              checked={Boolean(checked[name])}
              onChange={(event) => {
                const isChecked = event.currentTarget.checked;
                setChecked((current) => ({ ...current, [name]: isChecked }));
              }}
            />
            {declaration[1]}
          </label>;
        })}</div>
      </section>)}
    </div>
    {remaining > 0 && <button type="button" data-show-errors name="action" value="finalize"
      className="text-sm font-semibold text-teal-800 underline">
      Review {remaining} unconfirmed {remaining === 1 ? "declaration" : "declarations"}
    </button>}
    <FinalizeButton ready={ready} complete={remaining === 0} readinessMessage={readinessMessage} />
  </>;
}
