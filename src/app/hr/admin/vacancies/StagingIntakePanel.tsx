"use client";

import { useActionState } from "react";
import { approveStagingIntakeAction, type StagingIntakeActionState } from "./intake-actions";

const initial: StagingIntakeActionState = { status: "idle" };

export function StagingIntakePanel({ approved }: { approved: boolean }) {
  const [approval, approve, approving] = useActionState(approveStagingIntakeAction, initial);
  return <section className="mt-7 rounded-2xl border bg-white p-5 space-y-4">
    <h2 className="text-xl font-bold">Staging candidate email verification</h2>
    <p className="text-sm">Approve the intake policy once. Candidates can then verify their own email with a one-time code and apply for advertised vacancies without requesting an access key from the company owner. Staging email safety rules still apply. Stage 2 identity review remains required.</p>
    {!approved && approval.status !== "success" && <form action={approve} className="space-y-2">
      <label className="flex items-center gap-2"><input name="approve" type="checkbox" required /> Approve self-service email verification, one active application per vacancy and committed application limits.</label>
      <button className="btn btn-primary" disabled={approving}>Approve staging intake</button>
    </form>}
    {approved && <p role="status">Staging email verification is approved.</p>}
    <p role={approval.status === "error" ? "alert" : "status"}>{approval.message}</p>
  </section>;
}
