"use client";

import { useActionState, type ReactNode } from "react";
import { createVacancyWithStateAction, type VacancyCreateState } from "./actions";

const initialState: VacancyCreateState = { status: "idle" };

export function VacancyCreateForm({ children }: { children: ReactNode }) {
  const [state, action, pending] = useActionState(createVacancyWithStateAction, initialState);
  return (
    <form action={action} aria-busy={pending} className="mt-7 grid gap-3 rounded-2xl border bg-white p-5 md:grid-cols-2">
      {children}
      {state.status === "error" && (
        <div className="md:col-span-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800" role="alert">
          <p className="font-semibold">{state.message ?? "Correct the highlighted vacancy details and try again."}</p>
          {state.fieldErrors && Object.entries(state.fieldErrors).length > 0 && (
            <ul className="mt-2 list-disc pl-5">
              {Object.entries(state.fieldErrors).map(([field, message]) => <li key={field}>{field}: {message}</li>)}
            </ul>
          )}
        </div>
      )}
      {state.status === "success" && <p role="status" className="md:col-span-2 text-sm text-emerald-700">Draft vacancy created. Submit it for approval before publishing.</p>}
      <button className="btn btn-primary md:col-span-2" disabled={pending}>{pending ? "Creating draft…" : "Create draft vacancy"}</button>
    </form>
  );
}
