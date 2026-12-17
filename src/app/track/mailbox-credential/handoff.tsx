'use client';

import { useEffect, useState } from "react";

export function MailboxCredentialHandoff() {
  const [message, setMessage] = useState("Checking the secure retrieval link…");
  const [credential, setCredential] = useState("");
  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const handoff = params.get("handoff");
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    if (!handoff) { setMessage("Open the original mailbox setup email again after signing in to the candidate portal."); return; }
    void fetch("/track/mailbox-credential/redeem", { method: "POST", headers: { "Content-Type": "application/json" },
      credentials: "same-origin", cache: "no-store", referrerPolicy: "no-referrer", body: JSON.stringify({ handoff }) })
      .then(async response => ({ response, data: await response.json() as { temporaryCredential?: string; error?: string } }))
      .then(({ response, data }) => {
        if (response.ok && typeof data.temporaryCredential === "string") { setCredential(data.temporaryCredential); setMessage("Use this temporary credential once at the company mailbox login, then change it immediately."); }
        else setMessage(data.error ?? "The credential could not be retrieved. Ask HR for a new setup message.");
      }).catch(() => setMessage("The credential could not be retrieved. Retry from the original email after signing in, or ask HR for a new setup message."));
  }, []);
  return <section aria-live="polite" className="space-y-3 rounded-lg border p-4"><p>{message}</p>{credential && <><label className="block text-sm font-semibold">Temporary mailbox credential<input className="input mt-1 font-mono" type="password" autoComplete="off" readOnly value={credential} onFocus={event => event.currentTarget.select()} /></label><button type="button" className="btn btn-secondary" onClick={() => void navigator.clipboard.writeText(credential)}>Copy temporary credential</button></>}</section>;
}
