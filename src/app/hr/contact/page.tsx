import { forbidden } from 'next/navigation';
import { listContactRetentionReviews } from '@/lib/contact-governance';
import { handleContactReviewFormAction } from './actions';

export const dynamic = 'force-dynamic';
export default async function ContactRetentionReviewPage() {
  const rows = await listContactRetentionReviews().catch(() => forbidden());
  const flag = (value: boolean | null) => value === null ? 'Unknown' : value ? 'Yes' : 'No';
  return <main className="mx-auto max-w-5xl p-6"><h1 className="text-3xl font-bold">Contact enquiry reviews</h1><p className="mt-2 text-slate-600">Review active enquiries at least every 30 days. Legal decisions and erasure follow the approved privacy process.</p>
    <div className="mt-6 space-y-4">{rows.map(row => <article key={row.id} className="rounded-xl border bg-white p-5">
      <h2 className="font-semibold">Enquiry {row.id}</h2><p className="mt-2 text-sm">State: {row.lifecycleState} · Jurisdiction: {row.jurisdictionCode ?? 'Awaiting approved classification'} · Legal hold: {flag(row.legalHold)} · Investigation: {flag(row.investigation)}</p>
      <p className="mt-2 text-sm">Next review: {row.nextReviewAt?.toISOString() ?? 'Review required'}</p>
      {['ACTIVE', 'CLOSED'].includes(row.lifecycleState) ? <form action={handleContactReviewFormAction.bind(null, row.lifecycleState === 'ACTIVE' ? 'REVIEW' : 'REOPEN')} className="mt-4 flex flex-wrap items-end gap-3">
        <input type="hidden" name="id" value={row.id}/><input type="hidden" name="version" value={row.governanceVersion}/>
        <label className="text-sm">Case reference<input className="input mt-1" name="reasonRef" minLength={3} maxLength={160} required placeholder="case:REFERENCE"/></label>
        {row.lifecycleState === 'ACTIVE' ? <><label className="text-sm"><input type="checkbox" name="purposeCompleted"/> Enquiry resolved and original processing purpose ended (required to close)</label><button className="btn btn-secondary" formAction={handleContactReviewFormAction.bind(null, 'REVIEW')}>Record review</button><button className="btn btn-primary" formAction={handleContactReviewFormAction.bind(null, 'CLOSE')}>Close enquiry</button></> : <button className="btn btn-secondary" formAction={handleContactReviewFormAction.bind(null, 'REOPEN')}>Reopen enquiry</button>}
      </form> : null}
    </article>)}{!rows.length ? <p>No enquiries are assigned to this review queue.</p> : null}</div>
  </main>;
}
