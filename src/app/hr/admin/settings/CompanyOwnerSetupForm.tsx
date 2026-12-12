"use client";

import { useActionState } from "react";
import { establishCompanyOwnerAction } from "./actions";

export function CompanyOwnerSetupForm() {
  const [state, action, pending] = useActionState(establishCompanyOwnerAction, { message: "", saved: false });
  if (state.saved) return <p className="mt-3 font-semibold" role="status">{state.message}</p>;
  return <form action={action} className="mt-4 space-y-3">
    <label className="flex gap-2">
      <input type="checkbox" name="confirm" required />
      I confirm that my account should be designated as the initial company owner for this organization.
    </label>
    <label className="block text-sm font-semibold">Audit reason
      <textarea className="input mt-1" name="reason" minLength={10} maxLength={500} required />
    </label>
    {state.message && <p className="text-sm text-red-700" role="alert">{state.message}</p>}
    <button className="btn btn-primary" type="submit" disabled={pending}>
      {pending ? "Establishing authority…" : "Establish company owner authority"}
    </button>
  </form>;
}
