import type { Metadata } from "next";
import { MailboxCredentialHandoff } from "./handoff";

export const metadata: Metadata = { title: "Secure mailbox credential retrieval", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function MailboxCredentialPage() {
  return <main className="mx-auto max-w-xl space-y-5 p-6"><h1 className="text-2xl font-bold">Secure mailbox credential retrieval</h1>
    <p className="text-sm text-slate-700">This protected link works once and expires after 30 minutes. Sign in to the candidate portal with your verified personal email before retrieving the temporary credential.</p>
    <MailboxCredentialHandoff /></main>;
}
