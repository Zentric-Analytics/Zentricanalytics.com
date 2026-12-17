'use client';

import { useState } from "react";
import { sendCompanyMailboxSetupAction } from "./actions";

export function MailboxSetupForm({ employeeId, applicationId, companyEmail, loginUrl, instructions }: {
  employeeId: string; applicationId: string; companyEmail: string; loginUrl: string; instructions: string;
}) {
  const [mode, setMode] = useState<"provider" | "temporary">("provider");
  return <form action={sendCompanyMailboxSetupAction} className="grid gap-3 rounded-lg bg-slate-50 p-4">
    <h3 className="font-semibold">Assign mailbox and send setup instructions to verified personal email</h3>
    <input type="hidden" name="employeeId" value={employeeId} /><input type="hidden" name="applicationId" value={applicationId} />
    <label className="grid gap-1">Company email<input className="input" name="companyEmail" type="email" defaultValue={companyEmail} required /></label>
    <label className="grid gap-1">Company mailbox login URL<input className="input" name="loginUrl" type="url" defaultValue={loginUrl} placeholder="Company-provided HTTPS login page" required /></label>
    <label className="grid gap-1">Setup method<select className="input" name="setupMode" value={mode} onChange={event => setMode(event.target.value as "provider" | "temporary")}><option value="provider">Provider secure setup link</option><option value="temporary">Temporary credential from provider</option></select></label>
    {mode === "provider" ? <label className="grid gap-1">Provider-issued secure setup link<input className="input" name="secureSetupLink" type="url" placeholder="One-time HTTPS link from the mailbox provider" required /></label> : <>
      <label className="grid gap-1">Provider-issued temporary credential<input className="input" name="temporaryCredential" type="password" autoComplete="new-password" minLength={12} maxLength={256} required /><span className="text-sm">The value is encrypted for one-time retrieval and never included in the email.</span></label>
      <label className="flex gap-2"><input name="providerRequiresChange" value="yes" type="checkbox" required /><span>The email provider forces a credential change at first sign-in and this temporary credential is intended for one-time setup.</span></label>
    </>}
    <label className="grid gap-1">Additional setup instructions<textarea className="input min-h-24" name="instructions" defaultValue={instructions} required minLength={5} maxLength={1000} /></label>
    <p className="text-sm">Instructions are sent only to the verified personal email. Never put a credential, one-time code or token in the instructions field.</p>
    <button className="btn btn-primary">Send company mailbox setup email</button>
  </form>;
}
