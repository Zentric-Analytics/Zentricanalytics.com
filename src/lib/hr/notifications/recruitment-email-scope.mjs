// These templates originate in the server-controlled recruitment workflow.
export const directRecruitmentTemplates = new Set([
  "application-received", "access-code", "stage-2-rejected",
  "stage-3-rejected", "stage-3-correction-requested",
  "stage-4-unlocked", "stage-6-rejected", "stage-6-correction-requested", "stage-7-unlocked",
  "stage-7-rejected", "stage-7-correction-requested", "stage-8-unlocked",
]);

export const queuedRecruitmentTemplates = Object.freeze([
  "application-received", "application-rejected", "correction-requested", "stage-2-unlocked",
  "stage-2-correction-requested",
  "stage-2-approved-stage-3-available", "stage-3-instructions-available",
  "stage-5-agreement-released", "stage-5-correction-requested", "stage-5-rejected", "stage-6-unlocked",
  "hr-application-confirmation", "hr-application-rejected", "hr-application-withdrawn",
  "hr-application-reopened",
  "hr-new-application", "hr-recruitment-stage-submitted", "hr-interview-invitation", "hr-interview-reminder",
  "hr-interview-rescheduled", "hr-interview-cancelled", "hr-assessment-assigned", "hr-assessment-cancelled",
  "hr-offer-issued", "hr-offer-reminder", "hr-offer-accepted", "hr-offer-declined", "hr-offer-approval-rejected",
  "hr-offer-amendment-issued", "hr-offer-amendment-accepted", "hr-offer-amendment-declined",
  "hr-recruitment-finalized", "hr-recruitment-final-correction", "hr-recruitment-final-rejected",
  "hr-handover-created", "hr-legacy-onboarding-ready", "hr-employee-activated",
  "hr-vacancy-draft", "hr-vacancy-pending_approval", "hr-vacancy-returned_for_correction",
  "hr-vacancy-approved", "hr-vacancy-scheduled", "hr-vacancy-open", "hr-vacancy-paused",
  "hr-vacancy-closed", "hr-vacancy-filled", "hr-vacancy-cancelled",
]);
export const contextualRecruitmentTemplates = Object.freeze([
  "hr-document-requested", "hr-document-available", "hr-document-rejected", "hr-account-invitation",
  "hr-mailbox-welcome", "hr-mfa-enrollment", "hr-password-reset", "hr-password-reset-complete",
]);

export const recruitmentScopeField = "stagingRecruitmentScope";
export const recruitmentScopeVersion = 1;

export function isScopedRecruitmentEmail(row) {
  return (queuedRecruitmentTemplates.includes(row.template) || contextualRecruitmentTemplates.includes(row.template)) &&
    row.payload !== null && typeof row.payload === "object" &&
    Object.hasOwn(row.payload, recruitmentScopeField) &&
    row.payload[recruitmentScopeField] === recruitmentScopeVersion;
}
