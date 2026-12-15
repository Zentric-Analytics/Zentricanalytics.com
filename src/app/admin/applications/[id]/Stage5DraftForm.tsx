"use client";

import Link from "next/link";
import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { saveStage5DraftFormAction, type Stage5DraftFormState } from "../actions";

type Values = Record<string, string>;
const initialState: Stage5DraftFormState = { status: "idle" };

export function Stage5DraftForm({ applicationId, agreementRevision, version, values: initialValues, inheritedDepartment }: {
  applicationId: string; agreementRevision: string; version: number; values: Values; inheritedDepartment: boolean;
}) {
  const [state, action, pending] = useActionState(saveStage5DraftFormAction, initialState);
  const [formValues, setFormValues] = useState(initialValues);
  const router = useRouter();
  useEffect(() => { if (state.status === "saved") { router.replace(`/admin/applications/${applicationId}`); router.refresh(); } }, [state.status, applicationId, router]);
  useEffect(() => { if (state.values) setFormValues(state.values); }, [state.values]);
  const values = formValues;
  const fieldError = (field: string) => state.fieldErrors?.[field];
  const update = (name: string, value: string) => setFormValues(previous => ({ ...previous, [name]: value }));
  const text = (name: string, label: string, options: { required?: boolean; minLength?: number; maxLength?: number; readOnly?: boolean } = {}) => <label className="text-sm font-semibold" key={name}>{label}<input className="input mt-1" name={name} value={values[name] ?? ""} required={options.required} minLength={options.minLength} maxLength={options.maxLength} readOnly={options.readOnly} aria-invalid={Boolean(fieldError(name))} aria-describedby={fieldError(name) ? `${name}-error` : undefined} onChange={event => update(name, event.target.value)} />{fieldError(name) ? <span id={`${name}-error`} className="mt-1 block text-sm font-medium text-red-700">{fieldError(name)}</span> : null}</label>;
  const area = (name: string, label: string, maxLength: number, rows: number, required: boolean, minLength = 5) => <label className="text-sm font-semibold md:col-span-2" key={name}>{label}<textarea className="input mt-1 min-h-24 w-full" name={name} value={values[name] ?? ""} required={required} minLength={required ? minLength : undefined} maxLength={maxLength} rows={rows} aria-invalid={Boolean(fieldError(name))} aria-describedby={fieldError(name) ? `${name}-error` : undefined} onChange={event => update(name, event.target.value)} />{fieldError(name) ? <span id={`${name}-error`} className="mt-1 block text-sm font-medium text-red-700">{fieldError(name)}</span> : null}</label>;
  return <form action={action} aria-busy={pending} className="mt-5 space-y-4 rounded-2xl border border-slate-200 p-4">
    <input type="hidden" name="applicationDbId" value={applicationId} /><input type="hidden" name="expectedAgreementRevision" value={agreementRevision} /><input type="hidden" name="version" value={version} />
    {state.message ? <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-900">{state.message}</p> : null}
    {state.fieldErrors?.form ? <p role="alert" className="text-sm font-medium text-red-700">{state.fieldErrors.form}</p> : null}
    <div className="grid gap-4 md:grid-cols-2">
      {text("title", "Agreement title", { required: true, minLength: 2, maxLength: 160 })}
      {text("roleOffered", "Contractual job position", { required: true, minLength: 2, maxLength: 160, readOnly: true })}
      {text("departmentTeam", inheritedDepartment ? "Inherited department / job position" : "Department / team", { maxLength: 203, readOnly: inheritedDepartment })}
      {text("reportingManager", "Reporting manager", { maxLength: 160 })}
      {text("workMode", "Work mode", { required: true, minLength: 2, maxLength: 80, readOnly: true })}
      {text("compensationSalary", "Compensation / salary", { required: true, minLength: 2, maxLength: 500, readOnly: true })}
      {text("probationPeriod", "Probation period", { maxLength: 160 })}
      {text("workingHours", "Working hours / schedule", { required: true, minLength: 2, maxLength: 1000 })}
      <label className="text-sm font-semibold">Agreement expiry date<input className="input mt-1" type="date" name="agreementExpiryDate" value={values.agreementExpiryDate ?? ""} onChange={event => update("agreementExpiryDate", event.target.value)} aria-invalid={Boolean(fieldError("agreementExpiryDate"))} aria-describedby={fieldError("agreementExpiryDate") ? "agreementExpiryDate-error" : undefined} />{fieldError("agreementExpiryDate") ? <span id="agreementExpiryDate-error" className="mt-1 block text-sm text-red-700">{fieldError("agreementExpiryDate")}</span> : null}</label>
      <label className="text-sm font-semibold">Contractual employment start<input className="input mt-1" type="date" name="startDate" value={values.startDate ?? ""} readOnly aria-invalid={Boolean(fieldError("startDate"))} /><span className="mt-1 block text-xs text-slate-500">Inherited from the accepted offer.</span>{fieldError("startDate") ? <span className="mt-1 block text-sm text-red-700">{fieldError("startDate")}</span> : null}</label>
      {area("dutiesAndResponsibilities", "Duties and responsibilities", 5000, 4, true)}
      {area("confidentialityAndDataProtection", "Confidentiality / data protection clause", 5000, 4, true)}
      {area("equipmentAndSystemAccess", "Equipment / system access note", 3000, 3, true)}
      {area("specialConditions", "Special conditions", 3000, 3, false)}
      {area("agreementText", "Employment agreement text", 50000, 10, true, 20)}
    </div>
    <p className="text-xs text-slate-500">Agreement text: 20–50,000 characters. Duties, confidentiality, equipment and schedule fields have server-validated length limits.</p>
    <div className="flex flex-wrap gap-2"><button className="btn btn-primary" disabled={pending}>{pending ? "Saving draft…" : "Save Stage 5 Draft"}</button><Link className="btn btn-secondary" href={`/admin/applications/${applicationId}`}>Cancel editing</Link></div>
  </form>;
}
