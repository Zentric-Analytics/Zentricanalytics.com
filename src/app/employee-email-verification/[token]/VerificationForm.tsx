"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { verifyEmployeePersonalEmailAction, type VerificationFormState } from "./actions";

const initial: VerificationFormState = { message: "", verified: false };
function SubmitButton() {
  const { pending } = useFormStatus();
  return <button className="btn btn-primary" type="submit" disabled={pending}>{pending ? "Verifying…" : "Verify email ownership"}</button>;
}

export function VerificationForm({ token, active }: { token: string; active: boolean }) {
  const [state, action] = useActionState(verifyEmployeePersonalEmailAction, initial);
  if (!active || state.verified) return <p role="status" className="rounded bg-green-50 p-4">{state.verified ? state.message : "This link has expired or was already used. Contact authorized HR to request a new code."}</p>;
  return <form action={action} className="mt-6 grid gap-4">
    <input type="hidden" name="token" value={token} />
    <label className="grid gap-1">Six-digit code<input className="input" name="code" inputMode="numeric" pattern="[0-9]{6}" autoComplete="one-time-code" minLength={6} maxLength={6} required /></label>
    {state.message && <p role="alert" className="rounded bg-amber-50 p-3">{state.message}</p>}
    <SubmitButton />
  </form>;
}
