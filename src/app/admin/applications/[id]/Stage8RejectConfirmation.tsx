"use client";

import { useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
export function Stage8RejectConfirmation() {
  const [open, setOpen] = useState(false);
  const { pending } = useFormStatus();
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) dialog.current?.querySelector<HTMLButtonElement>("button:not([disabled])")?.focus();
    else if (wasOpen.current) trigger.current?.focus();
    wasOpen.current = open;
  }, [open]);
  const trapFocus = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && !pending) { setOpen(false); return; }
    if (event.key !== "Tab" || !dialog.current) return;
    const items = [...dialog.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')];
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };
  return <>
    <button ref={trigger} className="btn btn-danger" type="button" onClick={() => setOpen(true)}>Reject at Final Review</button>
    {open ? <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/50 p-4">
      <section ref={dialog} role="alertdialog" aria-modal="true" aria-labelledby="stage8-reject-title" aria-describedby="stage8-reject-description" onKeyDown={trapFocus} className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl">
        <h2 id="stage8-reject-title" className="text-xl font-bold">Reject this application?</h2>
        <p id="stage8-reject-description" className="mt-3 text-sm text-slate-700">You are about to reject this candidate&apos;s application. This will end the current recruitment process and initiate a rejection notification. Confirm that this is your intended decision.</p>
        <div className="mt-6 flex flex-wrap justify-end gap-3">
          <button className="btn btn-secondary" type="button" onClick={() => setOpen(false)} disabled={pending} autoFocus>Cancel</button>
          <button className="btn btn-danger" type="submit" name="action" value="reject" disabled={pending}>{pending ? "Submitting…" : "Confirm Rejection"}</button>
        </div>
      </section>
    </div> : null}
  </>;
}
