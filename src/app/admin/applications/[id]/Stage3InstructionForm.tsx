"use client";

import { startTransition, useActionState, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { RecruitmentForm } from "@/components/RecruitmentForm";
import {
  stage3IncludesInterview, stage3InstructionLimits, stage3InterviewModes, stage3ScreeningTypes, type Stage3Metadata,
} from "@/lib/hiring";
import { parseStage3DraftForm, type Stage3Draft } from "@/lib/hr/recruitment/stage3-form-state";
import { adminStage3InstructionAction } from "../actions";

export function Stage3DraftSummary({ draft }: { draft: Stage3Draft }) {
  const data = draft.instructions;
  const details = [
    ["Screening type", data.screeningType], ["Title", data.title],
    ...(stage3IncludesInterview(data.screeningType) ? [
      ["Interview mode", data.interviewMode], ["Meeting link", data.meetingLink],
      ["Location", data.location], ["Scheduled date and time", data.scheduledAt],
    ] : []),
    ["Deadline", data.deadlineAt],
    ["Candidate response required", data.requiresCandidateResponse ? "Yes" : "No"],
    ["Assessment upload required", data.requiresUpload ? "Yes" : "No"],
    ...(data.requiresUpload ? [["Upload instructions", data.allowedUploadNote]] : []),
  ];
  return <section className="space-y-4 rounded-2xl bg-slate-50 p-4">
    <div>
      <h3 className="font-bold">Saved Stage 3 draft · revision {draft.version}</h3>
      <p className="mt-1 text-sm text-slate-700">This draft is private until release. Review the saved instructions below.</p>
    </div>
    <dl className="grid gap-4 text-sm sm:grid-cols-2">
      {details.map(([label, value]) => <div key={label} className="min-w-0">
        <dt className="font-semibold">{label}</dt>
        <dd className="whitespace-pre-wrap break-words text-slate-700">{value || "Not specified"}</dd>
      </div>)}
      <div className="min-w-0 border-t border-slate-200 pt-3 sm:col-span-2">
        <dt className="font-semibold">Candidate instructions</dt>
        <dd className="mt-1 whitespace-pre-wrap break-words text-slate-700">{data.instructions}</dd>
      </div>
    </dl>
  </section>;
}

export function Stage3InstructionForm({ applicationId, saved, draft }: {
  applicationId: string;
  saved: Partial<Stage3Metadata>;
  draft: Stage3Draft | null;
}) {
  const [state, submit, pending] = useActionState(adminStage3InstructionAction, { status: "idle" });
  const [editingRevision, setEditingRevision] = useState("");
  const inFlight = useRef(false);
  const message = useRef<HTMLParagraphElement>(null);
  const revision = saved.updatedAt ?? saved.releasedAt ?? "";
  // The server refreshes this route after writing. A new revision always
  // returns to the persisted summary, never an old editor with a fresh token.
  const reviewing = draft && editingRevision !== draft.revision;
  useEffect(() => {
    if (!pending) inFlight.current = false;
    if (!pending && !state.errors) message.current?.focus();
  }, [pending, state]);

  return <RecruitmentForm key={draft?.revision ?? revision} action={submit} aria-busy={pending}
    className="mt-5 space-y-5 rounded-2xl border border-slate-200 p-4" serverErrors={state.errors}
    validate={reviewing ? undefined : form => {
      const result = parseStage3DraftForm(new FormData(form));
      return result.success ? {} : result.errors;
    }}
    onSubmit={event => {
      event.preventDefault();
      if (inFlight.current || pending) return;
      const data = new FormData(event.currentTarget);
      inFlight.current = true;
      startTransition(() => submit(data));
    }}>
    <input type="hidden" name="applicationDbId" value={applicationId} />
    <input type="hidden" name="action" value={reviewing ? "release" : "save"} />
    <input type="hidden" name="expectedRevision" value={revision} />
    <input type="hidden" name="expectedDraftRevision" value={draft?.revision ?? ""} />
    {state.message && <p ref={message} tabIndex={-1} role={state.status === "error" ? "alert" : "status"}
      className={state.status === "error" ? "text-sm font-semibold text-red-700" : "text-sm font-semibold text-teal-800"}>{state.message}</p>}
    {state.notification && <p className="text-sm text-slate-700">{state.notification}</p>}
    {reviewing ? <>
      <Stage3DraftSummary draft={draft} />
      <div key="review-actions" className="flex flex-wrap gap-2">
        <button className="btn btn-secondary" type="button" disabled={pending}
          onClick={event => { event.preventDefault(); setEditingRevision(draft.revision); }}>Edit Draft</button>
        <button className="btn btn-primary" type="submit" disabled={pending}>{pending ? "Releasing…" : "Release to Candidate"}</button>
      </div>
    </> : <>
      <Stage3Editor saved={draft?.instructions ?? saved} pending={pending} />
      <div key="editor-actions" className="flex flex-wrap gap-2">
        <button className="btn btn-primary" type="submit" disabled={pending}>{pending ? "Saving…" : "Save Stage 3 Draft"}</button>
        {draft && <button className="btn btn-secondary" type="button" disabled={pending}
          onClick={event => { event.preventDefault(); setEditingRevision(""); }}>Cancel editing</button>}
      </div>
    </>}
  </RecruitmentForm>;
}

function Stage3Editor({ saved, pending }: { saved: Partial<Stage3Metadata>; pending: boolean }) {
  const [screeningType, setScreeningType] = useState<string>(saved.screeningType ?? "Screening");
  const [requiresUpload, setRequiresUpload] = useState(Boolean(saved.requiresUpload));
  const prefix = useId();
  const interview = stage3IncludesInterview(screeningType);
  function field(name: string, label: string, requirement: "required" | "optional", render: (attributes: {
    id: string; name: string; className: string; required: boolean;
  }) => ReactNode) {
    const id = prefix + name;
    return <div>
      <label className="text-sm font-semibold" htmlFor={id}>{label} <span className="text-slate-600">({requirement})</span></label>
      {render({ id, name, className: "input mt-1", required: requirement === "required" })}
    </div>;
  }
  return <fieldset disabled={pending} className="space-y-5">
    <fieldset className="rounded-2xl bg-slate-50 p-4">
      <legend className="font-semibold">Screening setup</legend>
      <div className="grid gap-4 md:grid-cols-2">
        {field("screeningType", "Screening type", "required", attrs => <select {...attrs} value={screeningType}
          onChange={event => setScreeningType(event.target.value)}>
          {stage3ScreeningTypes.map(value => <option key={value}>{value}</option>)}
        </select>)}
        {field("title", "Title", "required", attrs => <input {...attrs} maxLength={stage3InstructionLimits.title} defaultValue={saved.title ?? ""} />)}
      </div>
    </fieldset>
    <fieldset hidden={!interview} disabled={!interview} className="rounded-2xl bg-slate-50 p-4">
      <legend className="font-semibold">Interview details</legend>
      <div className="grid gap-4 md:grid-cols-2">
        {field("interviewMode", "Interview mode", "required", attrs => <select {...attrs} defaultValue={saved.interviewMode ?? "Not applicable"}>
          {stage3InterviewModes.map(value => <option key={value} value={value}>{value === "Not applicable" ? "Select interview mode" : value}</option>)}
        </select>)}
        {field("meetingLink", "Meeting link", "optional", attrs => <input {...attrs} inputMode="url" placeholder="https://"
          maxLength={stage3InstructionLimits.meetingLink} defaultValue={saved.meetingLink ?? ""} />)}
        {field("location", "Location", "optional", attrs => <input {...attrs} maxLength={stage3InstructionLimits.location} defaultValue={saved.location ?? ""} />)}
        {field("scheduledAt", "Scheduled date and time", "optional", attrs => <input {...attrs} type="datetime-local" defaultValue={saved.scheduledAt ?? ""} />)}
      </div>
    </fieldset>
    <fieldset className="rounded-2xl bg-slate-50 p-4">
      <legend className="font-semibold">Assessment requirements and candidate response</legend>
      <div className="grid gap-4 md:grid-cols-2">
        {field("deadlineAt", "Deadline", "optional", attrs => <input {...attrs} type="datetime-local" defaultValue={saved.deadlineAt ?? ""} />)}
        <div hidden={!requiresUpload}>
          {field("allowedUploadNote", "Upload instructions", "optional", attrs =>
            <input {...attrs} disabled={!requiresUpload} maxLength={stage3InstructionLimits.allowedUploadNote} defaultValue={saved.allowedUploadNote ?? ""} />)}
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-4 text-sm font-semibold">
        <label className="flex gap-2"><input name="requiresCandidateResponse" type="checkbox"
          defaultChecked={saved.requiresCandidateResponse ?? true} /> Candidate response required</label>
        <label className="flex gap-2"><input name="requiresUpload" type="checkbox" checked={requiresUpload}
          onChange={event => setRequiresUpload(event.target.checked)} /> Assessment upload required</label>
      </div>
    </fieldset>
    {field("instructions", "Candidate instructions", "required", attrs => <textarea {...attrs}
      className={attrs.className + " min-h-32"} maxLength={stage3InstructionLimits.instructions} defaultValue={saved.instructions ?? ""} />)}
  </fieldset>;
}
