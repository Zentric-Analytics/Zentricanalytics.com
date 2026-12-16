'use client';

import applicationStyles from '../../apply/application.module.css';
import formStyles from '../portal/portal-forms.module.css';
import offerStyles from '../portal/portal-offer.module.css';

import Link from 'next/link';
import { useFormStatus } from 'react-dom';
import { verifyAccessCode } from '../actions';

type VerifyCodeFormProps = {
  applicationId?: string;
  email?: string;
  requested?: boolean;
  verifiedFailed?: boolean;
};

function SubmitButton() {
  const status = useFormStatus();
  return (
    <button className="btn btn-primary w-full justify-center sm:w-auto" type="submit" disabled={status.pending} aria-disabled={status.pending}>
      {status.pending ? 'Verifying...' : 'Open portal'}
    </button>
  );
}

export function VerifyCodeForm({ applicationId, email, requested, verifiedFailed }: VerifyCodeFormProps) {
  return (
    <div className={applicationStyles.formColumn}>
      <form action={verifyAccessCode} className={`space-y-6 ${formStyles.controls}`} aria-labelledby="track-verify-heading">
        <header className={applicationStyles.intro}>
          <p className={applicationStyles.stageLabel}>Verification</p>
          <h1 id="track-verify-heading">
            Enter your passcode
          </h1>
          <p className={applicationStyles.introText}>Enter the latest code sent to your email.</p>
        </header>

        {requested ? (
          <div className={`${offerStyles.status} ${offerStyles.complete}`} role="status">
            <p className="font-semibold">If the details match Zentric Analytics records, a code was sent.</p>
            <p className="mt-1 text-sm">Use the latest email code to continue.</p>
          </div>
        ) : null}

        {verifiedFailed ? (
          <div className={`${offerStyles.status} ${offerStyles.declined}`} role="alert">
            <p className="font-semibold">The code is invalid or expired.</p>
            <p className="mt-1 text-sm">Check the latest code or request a new one.</p>
          </div>
        ) : null}

        <input type="hidden" name="applicationId" value={applicationId ?? ''} />
        <input type="hidden" name="email" value={email ?? ''} />

        <label className="field text-base font-semibold text-slate-900">
          One-time passcode
          <input className="input bg-white text-lg tracking-widest" name="code" inputMode="numeric" autoComplete="one-time-code" placeholder="123456" required autoFocus />
        </label>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <SubmitButton />
          <Link className="text-sm font-semibold text-brand underline-offset-4 hover:underline" href="/track">
            Request a new code
          </Link>
        </div>
      </form>
    </div>
  );
}
