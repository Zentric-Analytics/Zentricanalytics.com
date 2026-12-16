import { describe, expect, it } from "vitest";
import {
  documentInspectionIssueMessage,
  documentInspectionIssueResolution,
  documentInspectionIssueStatus,
  RecruitmentDocumentInspectionError,
  type DocumentInspectionIssue,
} from "../src/lib/hr/recruitment/document-inspection-readiness";

describe("shared exact-document inspection readiness", () => {
  const cases: Array<[DocumentInspectionIssue, number]> = [
    ["REVIEW_AUTHORIZATION_REQUIRED", 403],
    ["CURRENT_SUBMISSION_REQUIRED", 409],
    ["SUBMISSION_CHANGED", 409],
    ["DOCUMENT_NOT_CURRENT", 409],
    ["DOCUMENT_NOT_SUBMITTED", 409],
    ["DOCUMENT_VERSION_CHANGED", 409],
    ["STORAGE_CUSTODY_INCOMPLETE", 423],
    ["SECURITY_SCAN_PENDING", 423],
    ["SECURITY_SCAN_BLOCKED", 423],
    ["DOCUMENT_UNAVAILABLE", 404],
    ["INSPECTION_REQUIRED", 409],
    ["SYSTEM_FAILURE", 500],
  ];

  it.each(cases)("maps %s to a safe actionable result", (issue, status) => {
    expect(documentInspectionIssueStatus(issue)).toBe(status);
    expect(documentInspectionIssueMessage(issue).length).toBeGreaterThan(20);
    expect(documentInspectionIssueResolution(issue).length).toBeGreaterThan(10);
    expect(documentInspectionIssueMessage(issue)).not.toMatch(/arn:|s3:\/\/|secret|password/i);
  });

  it("carries a typed reason for backend and route handling", () => {
    const error = new RecruitmentDocumentInspectionError("SUBMISSION_CHANGED");
    expect(error).toBeInstanceOf(Error);
    expect(error.issue).toBe("SUBMISSION_CHANGED");
    expect(error.message).toBe(documentInspectionIssueMessage("SUBMISSION_CHANGED"));
  });
});
