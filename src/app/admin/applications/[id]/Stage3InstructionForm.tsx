"use client";

import { startTransition, useActionState, useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  stage3IncludesInterview, stage3InstructionLimits, stage3InterviewModes, stage3ScreeningTypes, type Stage3Metadata,
} from "@/lib/hiring";
import { adminStage3InstructionAction } from "../actions";

export function Stage3InstructionForm({ applicationId, saved }: {
  applicationId: string;
  saved: Partial<Stage3Metadata>;
}) {
  const [state, submit, pending] = useActionState(adminStage3InstructionAction, { status: "idle" });
  const [screeningType, setScreeningType] = useState<string>(saved.screeningType ?? "Screening");
  const [requiresUpload, setRequiresUpload] = useState(Boolean(saved.requiresUpload));
  const [revision, setRevision] = useState(saved.updatedAt ?? saved.releasedAt ?? "");
  const prefix = useId();
  const inFlight = useRef(false);
  const message = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (!pending) inFlight.current = false;
    if (state.revision !== undefined) setRevision(state.revision);
    if (state.status === "error") message.current?.focus();
  }, [pending, state]);

  const interview = stage3IncludesInterview(screeningType);
  function field(name: string, label: string, requirement: "required" | "optional", render: (attributes: {
    id: string; name: string; className: string; required: boolean; "aria-invalid": boolean; "aria-describedby"?: string;
  }) => ReactNode) {
    const id = prefix + name;
    const error = state.errors?.[name];
    return <div>
      <label className="text-sm font-semibold" htmlFor={id}>{label} <span className="text-slate-600">({requirement})</span></label>
      {render({ id, name, className: "input mt-1", required: requirement === "required",
        "aria-invalid": Boolean(error), "aria-describedby": error ? id + "-error" : undefined })}
      {error && <p id={id + "-error"} className="mt-1 text-sm text-red-700">{error}</p>}
    </div>;
  }

  return <form action={submit} noValidate aria-busy={pending} className="mt-5 space-y-5 rounded-2xl border border-slate-200 p-4"
    onSubmit={event => {
      event.preventDefault();
      if (inFlight.current || pending) return;
      const data = new FormData(event.currentTarget);
      inFlight.current = true;
      startTransition(() => submit(data));
    }}>
    <input type="hidden" name="applicationDbId" value={applicationId} />
    <input type="hidden" name="expectedRevision" value={revision} />
    {state.message && <p ref={message} tabIndex={-1} role={state.status === "error" ? "alert" : "status"}
      className={state.status === "error" ? "text-sm font-semibold text-red-700" : "text-sm font-semibold text-teal-800"}>{state.message}</p>}
    {state.notification && <p className="text-sm text-slate-700">{state.notification}</p>}
    <fieldset disabled={pending} className="space-y-5">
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
    </fieldset>
    <button className="btn btn-primary" type="submit" disabled={pending}>
      {pending ? "Saving Stage 3 instructions…" : "Release/update Stage 3 instructions"}
    </button>
  </form>;
}
