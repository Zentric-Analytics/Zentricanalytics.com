'use client';

import applicationStyles from '../apply/application.module.css';
import formStyles from './portal/portal-forms.module.css';
import offerStyles from './portal/portal-offer.module.css';

import { useFormStatus } from 'react-dom';
import { requestAccessCode } from './actions';

type TrackFormsProps = {
  applicationId?: string;
  email?: string;
  limited?: boolean;
  error?: boolean;
};

function SubmitButton() {
  const status = useFormStatus();
  return (
    <button className="btn btn-primary w-full justify-center sm:w-auto" type="submit" disabled={status.pending} aria-disabled={status.pending}>
      {status.pending ? 'Sending...' : 'Send code'}
    </button>
  );
}

export function TrackForms({ applicationId, email, limited, error }: TrackFormsProps) {
  return (
    <div className={applicationStyles.formColumn}>
      <form action={requestAccessCode} className={`space-y-6 ${formStyles.controls}`} aria-labelledby="track-access-heading">
        <header className={applicationStyles.intro}>
          <p className={applicationStyles.stageLabel}>Secure access</p>
          <h1 id="track-access-heading">
            Open your candidate portal
          </h1>
          <p className={applicationStyles.introText}>
            Enter your Application ID and email. If the details match Zentric Analytics records, we will send a one-time code to that email.
          </p>
        </header>

        {limited ? (
          <div className={`${offerStyles.status} ${offerStyles.attention}`} role="status">
            <p className="font-semibold">Please wait before requesting another code.</p>
            <p className="mt-1 text-sm">Try again after the wait period.</p>
          </div>
        ) : null}

        {error ? (
          <div className={`${offerStyles.status} ${offerStyles.declined}`} role="alert">
            <p className="font-semibold">We could not process the request.</p>
            <p className="mt-1 text-sm">Please try again shortly.</p>
          </div>
        ) : null}

        <div className="grid gap-4">
          <label className="field">
            Application ID
            <input className="input" name="applicationId" defaultValue={applicationId} placeholder="ZA-APP-2026-00041" autoComplete="off" required />
          </label>

          <label className="field">
            Email
            <input className="input" name="email" defaultValue={email} type="email" autoComplete="email" required />
          </label>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <SubmitButton />
          <p className="text-xs leading-5 text-slate-500">Codes expire quickly for your security.</p>
        </div>
      </form>
    </div>
  );
}
