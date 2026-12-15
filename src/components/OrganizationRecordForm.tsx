"use client";

import { startTransition, useActionState, useEffect, useId, useRef, useState } from "react";
import { RecruitmentForm, type RecruitmentValidator } from "./RecruitmentForm";
import type { OrganizationFormState } from "@/lib/hr/organization/form-result";

export type OrganizationOption = {
  value: string;
  label: string;
  parent?: string;
  effectiveFrom?: string;
  effectiveTo?: string | null;
};

export type OrganizationField = {
  name: string;
  label: string;
  type?: "text" | "date" | "time" | "datetime-local" | "number" | "textarea" | "hidden";
  options?: OrganizationOption[];
  required?: boolean;
  defaultValue?: string;
  maxLength?: number;
  min?: string;
  step?: string;
  prerequisite?: { href: string; label: string };
  dependsOn?: string;
  visibleWhen?: { field: string; value: string };
};

type Props = {
  action: (previous: OrganizationFormState, data: FormData) => Promise<OrganizationFormState>;
  fields: OrganizationField[];
  submitLabel: string;
  className: string;
  asOf?: string;
  resetOnSuccess?: boolean;
  validate?: RecruitmentValidator;
};

export function OrganizationRecordForm({ action, fields, submitLabel, className, asOf, validate, resetOnSuccess = true }: Props) {
  const [state, formAction, pending] = useActionState(action, { status: "idle" });
  const defaults = () => Object.fromEntries(fields.map(field => [field.name, field.defaultValue ?? ""]));
  const [draft, setDraft] = useState(defaults);
  const prefix = useId();
  const messageRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (state.status === "error" && !(validate && state.errors)) messageRef.current?.focus();
  }, [state, validate]);

  const date = draft.effectiveFrom || asOf;
  const visible = (field: OrganizationField) => !field.visibleWhen || draft[field.visibleWhen.field] === field.visibleWhen.value;
  const visibleOptions = (field: OrganizationField) => field.options?.filter(option => {
    if (field.dependsOn && option.parent !== draft[field.dependsOn]) return false;
    if (!date || !option.effectiveFrom) return true;
    const when = new Date(date).getTime();
    return new Date(option.effectiveFrom).getTime() <= when && (!option.effectiveTo || when < new Date(option.effectiveTo).getTime());
  });

  function change(field: OrganizationField, value: string) {
    setDraft(previous => {
      const next = { ...previous, [field.name]: value };
      for (const optionField of fields) {
        if (optionField.visibleWhen?.field === field.name && optionField.visibleWhen.value !== value) next[optionField.name] = "";
        if ((field.name === "effectiveFrom" && optionField.options?.some(option => option.effectiveFrom)) || optionField.dependsOn === field.name ||
          (optionField.dependsOn && next[optionField.dependsOn] !== previous[optionField.dependsOn])) next[optionField.name] = "";
      }
      return next;
    });
  }

  // The server returns a new state for each submission. Reset controlled values
  // only after confirmation, while preserving every value after a failed action.
  const [lastState, setLastState] = useState(state);
  if (state !== lastState) {
    setLastState(state);
    if (state.status === "success" && resetOnSuccess) setDraft(defaults());
  }

  const missing = fields.some(field => visible(field) && field.required && field.options && !visibleOptions(field)?.length);
  const Form = validate ? RecruitmentForm : "form";
  return <Form {...(validate ? { validate, serverErrors: state.errors } : {})} action={formAction} className={className} aria-busy={pending} onSubmit={event => {
    // Dispatch after preventing React's automatic reset of select controls.
    event.preventDefault();
    if (pending || missing) return;
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  }}>
    {fields.filter(visible).map(field => {
      const id = prefix + field.name;
      const options = visibleOptions(field);
      const error = validate ? undefined : state.errors?.[field.name];
      const value = draft[field.name] ?? "";
      if (field.type === "hidden") return <input key={field.name} type="hidden" name={field.name} value={field.defaultValue ?? ""} />;
      const empty = options?.length === 0;
      const waitingForParent = field.dependsOn && !draft[field.dependsOn];
      const control = { id, name: field.name, className: "input", value, required: field.required,
        "aria-invalid": validate ? undefined : !!error, "aria-describedby": (error || empty) ? id + "-feedback" : undefined };
      return <div key={field.name}>
        <label htmlFor={id}>{field.label}</label>
        {options ? <select {...control} disabled={pending || (empty && field.required)} onChange={event => change(field, event.target.value)}>
          <option value="">{field.required ? "Select " + field.label.toLowerCase() : "None"}</option>
          {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select> : field.type === "textarea" ? <textarea {...control} disabled={pending} maxLength={field.maxLength} onChange={event => change(field, event.target.value)} />
          : <input {...control} disabled={pending} type={field.type ?? "text"} min={field.min} step={field.step} maxLength={field.maxLength} onChange={event => change(field, event.target.value)} />}
        {error && <p id={id + "-feedback"} className="text-sm text-red-700">{error}</p>}
        {!error && empty && field.required && <p id={id + "-feedback"} className="text-sm">
          {waitingForParent ? "Select the parent above to see available options." : <>
            No eligible {field.label.toLowerCase()} is available{date ? " for this date" : ""}.
            {field.prerequisite && <> <a className="underline" href={field.prerequisite.href}>{field.prerequisite.label}</a></>}
          </>}
        </p>}
      </div>;
    })}
    <button className="btn btn-primary" disabled={pending || missing}>{pending ? "Saving…" : submitLabel}</button>
    {state.message && <p ref={messageRef} className="text-sm" tabIndex={-1} role={state.status === "error" ? "alert" : "status"}>{state.message}</p>}
  </Form>;
}
