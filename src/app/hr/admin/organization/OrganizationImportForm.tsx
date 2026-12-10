"use client";

import { useActionState } from "react";
import { commitOrganizationImportWithStateAction, validateOrganizationImportWithStateAction } from "./actions";

export function OrganizationImportForm({ batchId, rowCount }: { batchId?: string; rowCount?: number }) {
  const [state, action, pending] = useActionState(batchId ? commitOrganizationImportWithStateAction : validateOrganizationImportWithStateAction, { status: "idle" });
  return <form action={action} className="mt-4 flex flex-wrap gap-3" aria-busy={pending}>
    {batchId ? <input type="hidden" name="batchId" value={batchId} /> : <>
      <select className="input" name="kind" aria-label="Import type"><option value="legal-entity">Legal entities</option><option value="job-family">Job families</option><option value="grade">Grades</option></select>
      <input className="input" name="file" aria-label="Organization CSV file" type="file" accept=".csv,text/csv" required />
    </>}
    <button className="btn btn-primary" disabled={pending}>{pending ? "Processing…" : batchId ? `Commit ${rowCount} rows` : "Validate import"}</button>
    {state.message && <p role={state.status === "error" ? "alert" : "status"}>{state.message}</p>}
  </form>;
}
