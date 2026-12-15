"use client";

import { useEffect, useRef, useState } from "react";
import { RecruitmentForm } from "@/components/RecruitmentForm";
import { adminStage8ReopenAction } from "../actions";

export function Stage8ReopenConfirmation({ applicationId }: { applicationId: string }) {
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) dialog.current?.querySelector<HTMLButtonElement>("button:not([disabled])")?.focus();
    else if (wasOpen.current) trigger.current?.focus();
    wasOpen.current = open;
  }, [open]);
  const trapFocus = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && !submitting) { setOpen(false); return; }
    if (event.key !== "Tab" || !dialog.current) return;
    const items = [...dialog.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')];
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };
  return <>
    <button ref={trigger} className="btn btn-secondary" type="button" onClick={() => setOpen(true)}>Reopen Application</button>
    {open ? <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/50 p-4">
      <section ref={dialog} role="alertdialog" aria-modal="true" aria-labelledby="stage8-reopen-title" aria-describedby="stage8-reopen-description" onKeyDown={trapFocus} className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl">
        <h2 id="stage8-reopen-title" className="text-xl font-bold">Reopen this Stage 8 application?</h2>
        <p id="stage8-reopen-description" className="mt-3 text-sm text-slate-700">The original rejection will remain in the history. The application will return to final review only; this does not hire the candidate or complete outstanding HR requirements.</p>
        <RecruitmentForm action={adminStage8ReopenAction}
          validate={form => {
            const reason = String(new FormData(form).get("reason") ?? "").trim().replace(/\s+/g, " ");
            return reason.length < 10 ? { reason: "Give a reason of at least 10 characters, excluding extra spaces." } : {};
          }} onSubmit={() => setSubmitting(true)} className="mt-5 space-y-4">
          <input type="hidden" name="applicationDbId" value={applicationId} />
          <label className="block text-sm font-semibold">Reason for reopening<textarea className="input mt-1 w-full" name="reason" minLength={10} maxLength={1000} required rows={4} /></label>
          <div className="flex flex-wrap justify-end gap-3"><button className="btn btn-secondary" type="button" onClick={() => setOpen(false)} disabled={submitting} autoFocus>Cancel</button><button className="btn btn-primary" type="submit" disabled={submitting}>{submitting ? "Reopening…" : "Confirm Reopening"}</button></div>
        </RecruitmentForm>
      </section>
    </div> : null}
  </>;
}
