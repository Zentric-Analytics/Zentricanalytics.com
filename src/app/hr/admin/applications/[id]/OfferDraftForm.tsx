"use client";

import { useState, type ComponentProps } from "react";
import { OrganizationRecordForm } from "@/components/OrganizationRecordForm";
import type { RecruitmentValidator } from "@/components/RecruitmentForm";
import { contractualOfferDraftInput, resolveOfferExpiry } from "@/lib/hr/recruitment/offer-input";
import { employmentStartInput, resolveContractualEmploymentStart, usableWorksiteTimezone } from "@/lib/hr/recruitment/employment-start";

const validateOffer: RecruitmentValidator = form => {
  const raw = Object.fromEntries(new FormData(form));
  const errors: Record<string, string> = {};
  const start = { kind: raw.startKind, date: raw.startDate, time: raw.startTime || undefined };
  const result = contractualOfferDraftInput.safeParse({ ...raw, start });
  if (!result.success) {
    for (const issue of result.error.issues) {
      const [group, field] = issue.path;
      const target = group === "start" && typeof field === "string" ? "start" + field[0].toUpperCase() + field.slice(1) : String(group);
      errors[target] ??= issue.message;
    }
  }
  const zone = String(raw.timezone ?? "").trim();
  if (!usableWorksiteTimezone(zone)) {
    errors.timezone = "Enter a valid workplace time zone, such as Africa/Lagos.";
  } else {
    const parsed = employmentStartInput.safeParse(start);
    if (parsed.success) {
      try { resolveContractualEmploymentStart(parsed.data, zone); }
      catch (error) { errors.startTime = (error as Error).message; }
    }
    if (!errors.expiresAt && raw.expiresAt) {
      try { resolveOfferExpiry(String(raw.expiresAt), zone); }
      catch (error) { errors.expiresAt = (error as Error).message; }
    }
  }
  return errors;
};

export function OfferDraftForm(props: Omit<ComponentProps<typeof OrganizationRecordForm>, "validate">) {
  return <OrganizationRecordForm {...props} validate={validateOffer} />;
}

export function AmendmentStartFields() {
  const [kind, setKind] = useState("DATE_ONLY");
  return <>
    <label className="grid gap-1">How is the start specified in the contract?<select className="input" name="startKind" value={kind}
      onChange={event => setKind(event.currentTarget.value)}>
      <option value="DATE_ONLY">Calendar date only</option><option value="DATE_TIME">Date and time in the workplace time zone</option>
    </select></label>
    <label className="grid gap-1">New contractual start date<input className="input" name="startDate" type="date" required /></label>
    <label hidden={kind !== "DATE_TIME"} className={kind === "DATE_TIME" ? "grid gap-1" : "hidden"}>
      Start time in the workplace time zone<input className="input" name="startTime" type="time" required disabled={kind !== "DATE_TIME"} />
    </label>
  </>;
}
