export type DocumentInspectionIssue =
  | "REVIEW_AUTHORIZATION_REQUIRED"
  | "CURRENT_SUBMISSION_REQUIRED"
  | "SUBMISSION_CHANGED"
  | "DOCUMENT_NOT_CURRENT"
  | "DOCUMENT_NOT_SUBMITTED"
  | "DOCUMENT_VERSION_CHANGED"
  | "STORAGE_CUSTODY_INCOMPLETE"
  | "SECURITY_SCAN_PENDING"
  | "SECURITY_SCAN_BLOCKED"
  | "DOCUMENT_UNAVAILABLE"
  | "INSPECTION_REQUIRED"
  | "SYSTEM_FAILURE";

export class RecruitmentDocumentInspectionError extends Error {
  constructor(readonly issue: DocumentInspectionIssue) {
    super(documentInspectionIssueMessage(issue));
    this.name = "RecruitmentDocumentInspectionError";
  }
}

export function documentInspectionIssueStatus(issue: DocumentInspectionIssue) {
  switch (issue) {
    case "REVIEW_AUTHORIZATION_REQUIRED": return 403;
    case "CURRENT_SUBMISSION_REQUIRED":
    case "SUBMISSION_CHANGED":
    case "DOCUMENT_NOT_CURRENT":
    case "DOCUMENT_NOT_SUBMITTED":
    case "DOCUMENT_VERSION_CHANGED":
    case "INSPECTION_REQUIRED": return 409;
    case "STORAGE_CUSTODY_INCOMPLETE":
    case "SECURITY_SCAN_PENDING":
    case "SECURITY_SCAN_BLOCKED": return 423;
    case "DOCUMENT_UNAVAILABLE": return 404;
    case "SYSTEM_FAILURE": return 500;
  }
}

export function documentInspectionIssueMessage(issue: DocumentInspectionIssue) {
  switch (issue) {
    case "REVIEW_AUTHORIZATION_REQUIRED":
      return "An active scoped reviewer with document verification authority, or the designated primary administrator with the canonical ADMIN role and required MFA, must perform this review. If you are the primary administrator, confirm your account status and MFA in /hr/security; otherwise ask the primary administrator to resolve your scoped access.";
    case "CURRENT_SUBMISSION_REQUIRED":
      return "A current Stage 2 identity submission is required. Ask the candidate to submit the requested evidence through their verified portal.";
    case "SUBMISSION_CHANGED":
      return "The application changed after this page loaded. Reload and use the latest submission.";
    case "DOCUMENT_NOT_CURRENT":
      return "This file is not attached to the current Stage 2 submission. Use the current submitted file or request a replacement.";
    case "DOCUMENT_NOT_SUBMITTED":
      return "This file has not been submitted for review. Wait for the candidate's current submission.";
    case "DOCUMENT_VERSION_CHANGED":
      return "The exact file version changed or no longer matches its recorded custody. Reload and inspect the current version; if it is unavailable, request a replacement.";
    case "STORAGE_CUSTODY_INCOMPLETE":
      return "The private file's versioned storage custody is incomplete. Do not verify it. Restore the exact file through the approved storage recovery process or request a replacement.";
    case "SECURITY_SCAN_PENDING":
      return "The file is quarantined or its managed malware scan has not completed. Inspection remains blocked until the scanner releases the exact version.";
    case "SECURITY_SCAN_BLOCKED":
      return "The managed malware scan did not release this file. Keep it blocked and request a replacement through the governed document workflow.";
    case "DOCUMENT_UNAVAILABLE":
      return "The exact private file is unavailable. Request a replacement through the governed document workflow or restore the exact version from approved backup.";
    case "INSPECTION_REQUIRED":
      return "Open and inspect the exact current file before recording a verification decision.";
    case "SYSTEM_FAILURE":
      return "The document verification service could not complete this check. No inspection or decision was recorded. Retry later or ask an administrator to check service health.";
  }
}

export function documentInspectionIssueResolution(issue: DocumentInspectionIssue) {
  switch (issue) {
    case "REVIEW_AUTHORIZATION_REQUIRED": return "The primary administrator can act directly; if this is your account, confirm active status and required MFA at /hr/security. Other reviewers need a current scoped assignment and document verification permission.";
    case "CURRENT_SUBMISSION_REQUIRED":
    case "DOCUMENT_NOT_CURRENT":
    case "DOCUMENT_NOT_SUBMITTED": return "Request current evidence or a replacement from the candidate.";
    case "SUBMISSION_CHANGED":
    case "DOCUMENT_VERSION_CHANGED": return "Reload the application and review the latest exact file version.";
    case "STORAGE_CUSTODY_INCOMPLETE":
    case "DOCUMENT_UNAVAILABLE": return "Restore the exact private object or use the governed replacement request.";
    case "SECURITY_SCAN_PENDING": return "Wait for the managed scanner to finish; do not bypass quarantine.";
    case "SECURITY_SCAN_BLOCKED": return "Keep the object blocked and request a safe replacement.";
    case "INSPECTION_REQUIRED": return "Inspect the current released file before deciding.";
    case "SYSTEM_FAILURE": return "Retry after service health is restored; preserve the existing record.";
  }
}
