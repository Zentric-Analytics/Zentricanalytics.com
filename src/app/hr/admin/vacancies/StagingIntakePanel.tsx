"use client";

import { useActionState } from "react";
import { approveStagingIntakeAction, issueStagingCandidateKeyAction, type StagingIntakeActionState } from "./intake-actions";

const initial: StagingIntakeActionState = { status: "idle" };

export function StagingIntakePanel({ approved }: { approved: boolean }) {
  const [approval, approve, approving] = useActionState(approveStagingIntakeAction, initial);
  const [issue, register, issuing] = useActionState(issueStagingCandidateKeyAction, initial);
  return <section className="mt-7 rounded-2xl border bg-white p-5 space-y-4">
    <h2 className="text-xl font-bold">Reviewed staging candidate intake</h2>
    <p className="text-sm">Enable recruitment across advertised vacancies without the single-vacancy test fixture. Candidate access remains restricted to owner-verified identities and mailboxes permitted by staging email safety rules.</p>
    {!approved && <form action={approve} className="space-y-2">
      <label className="flex items-center gap-2"><input name="approve" type="checkbox" required /> Approve reviewed identity intake, one active application per vacancy and committed application limits.</label>
      <button className="btn btn-primary" disabled={approving}>Approve staging intake</button>
    </form>}
    <p role={approval.status === "error" ? "alert" : "status"}>{approval.message}</p>
    {(approved || approval.status === "success") && <form action={register} className="grid gap-3 md:grid-cols-2">
      <h3 className="font-semibold md:col-span-2">Register verified candidate or reissue access key</h3>
      <label>Verified first name<input className="input" name="firstName" required maxLength={100} /></label>
      <label>Verified last name<input className="input" name="lastName" required maxLength={100} /></label>
      <label>Verified email<input className="input" name="email" type="email" required maxLength={254} /></label>
      <label className="md:col-span-2"><input name="verified" type="checkbox" required /> I independently verified this candidate&apos;s identity and control of this mailbox.</label>
      <button className="btn btn-primary" disabled={issuing}>Issue one-time key</button>
    </form>}
    <p role={issue.status === "error" ? "alert" : "status"}>{issue.message}</p>
    {!issuing && issue.key && <div className="rounded-lg border p-3">
      <p className="font-semibold">One-time access key (confidential)</p>
      <code className="break-all select-all">{issue.key}</code>
      <p className="text-sm">Expires {issue.expiresAt}. Do not put this key in logs or public links.</p>
    </div>}
  </section>;
}
