import styles from './portal-offer.module.css';

const errors: Record<string, string> = {
  amendment_validation: 'Review the exact proposal and confirm your decision before submitting.',
  amendment_held: 'This amendment cannot proceed now. Your existing accepted terms remain in effect.',
  amendment_not_saved: 'Your decision was not saved. Reload the current proposal before trying again.',
  governed_offer_required: 'Contact HR for a current governed offer before accepting.',
  stage1_correction_changed: 'Reload your application and check the current correction request. If a résumé is requested, select it again.',
  stage1_correction_validation: 'Complete the requested fields and electronic signature. If a résumé was requested, use a supported document.',
  withdrawal_not_available: 'Review your current application status. Contact HR if you need help withdrawing.',
  exception_request_unavailable: 'A review request could not be recorded for this case. Refresh the tracker or contact recruitment.',
  offer_changed: 'The offer has changed. Reload and review the current offer when available before submitting your decision. No decision was saved.',
  offer_expired: 'This offer has expired. Contact the hiring team for an updated offer.',
  stage2_correction_changed: 'Reload Stage 2 and review the current correction request. If you chose replacement documents, select them again.',
  stage2_submit_failed: 'Stage 2 could not be saved. Review the form and reselect any missing primary ID, secondary ID or profile photo files.',
  stage3_submit_failed: 'Your response could not be saved. Review the current instructions and reselect your assessment file if it is missing.',
  stage6_submit_failed: 'Onboarding could not be saved. If you added an onboarding document, reselect it before trying again.',
  replacement_submit_failed: 'The replacement could not be saved. Check the current request and reselect the replacement document.',
  stage3_response_required: 'Enter your availability or confirmation before submitting.',
  stage3_upload_required: 'Choose a valid assessment file before submitting.',
  uploads_too_large: 'Keep the combined size of your uploads at 24 MB or less. Choose smaller files and try again.',
  replacement_file_invalid: 'Choose a supported document of 20 MB or less.',
  identity_recovery_unavailable: 'Identity recovery is not open for this application. Contact the hiring team to review the record.',
  eligibility_recovery_unavailable: 'Employment eligibility recovery is not configured for this application. Contact the hiring team.',
  eligibility_recovery_not_requested: 'A current eligibility verification is already recorded. Contact HR if you believe the evidence needs review.',
};
const successes: Record<string, string> = {
  amendment_accepted: 'Your amended terms are recorded. Review and sign the revised agreement when it becomes available.',
  amendment_declined: 'You declined the proposed amendment. Your previously accepted terms remain in effect.',
  stage1_correction_submitted: 'Your corrected application has been submitted for review.',
  application_withdrawn: 'Your application has been withdrawn.',
  exception_request_recorded: 'Your review request has been recorded.',
  stage2_submitted: 'Your candidate information has been submitted for review.',
  stage3_submitted: 'Your screening response has been submitted for review.',
  stage5_submitted: 'Your signed agreement has been submitted for review.',
  stage6_submitted: 'Your onboarding information has been submitted for review.',
  stage7_submitted: 'Your acknowledgements have been submitted for review.',
  offer_accepted: 'Your offer acceptance has been recorded.',
  offer_declined: 'Your offer decision has been recorded.',
  replacement_submitted: 'Your replacement document has been submitted for review.',
  identity_evidence_submitted: 'Your Stage 2 identity evidence was added to your existing record. An authorized HR reviewer must inspect and decide it; your completed stages were not changed.',
  eligibility_evidence_submitted: 'Your employment eligibility evidence was added to your existing onboarding record and is awaiting HR review.',
};
export function portalErrorMessage(code: string) {
  if (errors[code]) return errors[code];
  if (code.endsWith('_validation')) return 'We could not submit this form. Check the required fields and uploaded files, then try again.';
  if (/_locked$|_not_open$|_not_released$|_required$/.test(code)) return 'This step is not currently open for submission. Review your application status or contact the hiring team.';
  return 'We could not complete your submission. Review the current status before trying again. If the problem continues, contact the hiring team.';
}
function feedbackStage(code: string) {
  if (/^(offer_|governed_offer_|amendment_)/.test(code)) return 4;
  if (code.startsWith('identity_')) return 2;
  if (code.startsWith('eligibility_')) return 6;
  return Number(/^stage([1-8])_/.exec(code)?.[1] ?? 0);
}

export function PortalFeedback({ error, success, stage }: { error?: string; success?: string; stage?: number }) {
  const message = error ? portalErrorMessage(error) : success ? successes[success] : undefined;
  if (!message) return null;
  const source = feedbackStage(error || success || '');
  const text = stage && source && source !== stage
    ? error ? 'We could not complete your request. Check your application status or contact HR.' : 'Your response has been recorded.'
    : message;
  return <p role={error ? 'alert' : 'status'} className={`mb-4 ${styles.status} ${error ? styles.declined : styles.complete}`}>{text}</p>;
}
