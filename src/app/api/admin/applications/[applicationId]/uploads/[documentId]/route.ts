import { NextRequest, NextResponse } from "next/server";

import { requireRecruitmentRead, canReadRecruitmentSensitive } from "@/lib/hr/recruitment/stage-access";
import { applicantDocumentInspectionReadiness, DocumentInspectionBlocked, recordApplicantDocumentRead } from "@/lib/hr/recruitment/document-inspection";
import { recordStage2IdentityInspection, stage2IdentityInspectionReadiness } from "@/lib/hr/recruitment/stage2-identity";
import { StageAuthorityError } from "@/lib/hr/recruitment/stage-authority-error";
import { StageSubmissionChangedError } from "@/lib/hr/recruitment/stage-submission-guard";
import { documentInspectionIssueStatus, type DocumentInspectionIssue, RecruitmentDocumentInspectionError } from "@/lib/hr/recruitment/document-inspection-readiness";
import { prisma } from "@/lib/prisma";
import {
  privateUploadDiagnostic,
  ApplicantDocumentBlockedError,
  readPrivateUpload,
  sanitizeDownloadFilename,
} from "@/lib/storage";

const PREVIEW_SAFE_MIME_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
]);
const NO_STORE = { "Cache-Control": "no-store" };

type Diagnostic = {
  adminAuthenticated: boolean;
  applicationIdPresent: boolean;
  documentIdPresent: boolean;
  uploadedDocumentFound: boolean;
  provider: string;
  storageKeyPresent: boolean;
  mimeType: string;
  wantsDownload: boolean;
  inlineRequested: boolean;
  privateUploadReadSucceeded: boolean;
  responseStatus: number;
  issueCode?: string;
  errorName?: string;
};

function logDiagnostic(diagnostic: Diagnostic) {
  console.info("adminUploadedDocumentRequest", diagnostic);
}

function safeResponse(
  message: string,
  status: number,
  diagnostic: Diagnostic,
  errorName?: string,
  issueCode?: string,
) {
  logDiagnostic({ ...diagnostic, responseStatus: status, errorName, issueCode });
  return new NextResponse(message, { status, headers: NO_STORE });
}

export async function GET(
  request: NextRequest,
  {
    params,
  }: { params: Promise<{ applicationId: string; documentId: string }> },
) {
  const { applicationId = "", documentId = "" } = await params;
  const wantsDownload = request.nextUrl.searchParams.get("download") === "1";
  const diagnostic: Diagnostic = {
    adminAuthenticated: false,
    applicationIdPresent: Boolean(applicationId),
    documentIdPresent: Boolean(documentId),
    uploadedDocumentFound: false,
    provider: "unknown",
    storageKeyPresent: false,
    mimeType: "unknown",
    wantsDownload,
    inlineRequested: false,
    privateUploadReadSucceeded: false,
    responseStatus: 500,
  };

  let adminSession;
  try {
    adminSession = await requireRecruitmentRead(applicationId);
    diagnostic.adminAuthenticated = true;
  } catch (error) {
    return safeResponse(
      "Unauthorized",
      401,
      diagnostic,
      error instanceof Error ? error.name : "Unauthorized",
    );
  }

  const document = await prisma.uploadedDocument.findFirst({
    where: { id: documentId, applicationId },
    include: { applicantDocuments: { select: {
      submission: { select: { id: true, stage: { select: { stageOrder: true } } } },
    } } },
  });
  diagnostic.uploadedDocumentFound = Boolean(document);
  if (!document) return safeResponse("Document not found", 404, diagnostic);
  const stage2IdentitySubmissionId = request.nextUrl.searchParams.get("identityInspectionSubmissionId");
  const stageTwoLinks = document.applicantDocuments.filter(link => link.submission.stage.stageOrder === 2);
  if ((stage2IdentitySubmissionId || stageTwoLinks.length) && !(await canReadRecruitmentSensitive(applicationId))) {
    // Ordinary reviewers retain access to current submissions. Superseded files
    // require the same permission as the read-only submission history.
    const current = !stage2IdentitySubmissionId && await prisma.stageSubmission.findFirst({
      where: { stage: { applicationId, stageOrder: 2 } }, orderBy: { version: "desc" }, select: { id: true },
    });
    if (!current || !stageTwoLinks.some(link => link.submission.id === current.id)) {
      return safeResponse("Sensitive identity documents require assigned HR or sensitive-document permission.", 403, diagnostic);
    }
  }
  if ((/^Stage 6\b/i.test(document.kind) || document.applicantDocuments.some((link) => link.submission.stage.stageOrder >= 6)) && !(await canReadRecruitmentSensitive(applicationId))) {
    return safeResponse('Sensitive onboarding documents require assigned HR or sensitive-document permission.', 403, diagnostic);
  }

  if (stage2IdentitySubmissionId) {
    let readiness;
    try {
      readiness = await prisma.$transaction((tx) => stage2IdentityInspectionReadiness(tx, {
        organizationId: adminSession.organizationId, applicationId, actorUserId: adminSession.id,
        uploadedDocumentId: document.id, expectedSubmissionId: stage2IdentitySubmissionId,
      }, { checkAvailability: true }));
    } catch {
      return safeResponse("The document verification service could not complete this check. No inspection was recorded.", 500, diagnostic, "DocumentInspectionReadinessError", "SYSTEM_FAILURE");
    }
    if (readiness.status !== "READY") {
      const issue = readiness.status as DocumentInspectionIssue;
      return safeResponse(readiness.message, documentInspectionIssueStatus(issue), diagnostic, undefined, issue);
    }
  }

  const inspectionHandoverId = request.nextUrl.searchParams.get("inspectionHandoverId");
  const handoverVersion = Number(request.nextUrl.searchParams.get("documentVersion"));
  if (inspectionHandoverId) {
    if (!Number.isSafeInteger(handoverVersion) || handoverVersion < 1) return safeResponse("Invalid inspection version", 400, diagnostic);
    const readiness = await prisma.$transaction((tx) => applicantDocumentInspectionReadiness(tx, {
      organizationId: adminSession.organizationId, handoverId: inspectionHandoverId,
      uploadedDocumentId: document.id, documentVersion: handoverVersion, actorUserId: adminSession.id,
    }));
    if (readiness.status !== "READY") {
      const issue = readiness.status as DocumentInspectionIssue;
      return safeResponse(readiness.message, documentInspectionIssueStatus(issue), diagnostic, undefined, issue);
    }
  }

  diagnostic.provider = document.provider;
  diagnostic.storageKeyPresent = Boolean(document.storageKey);
  if (!document.provider || !document.storageKey) {
    return safeResponse(
      "Stored file missing from private storage. The upload record exists, but the file is not available on this server. Ask the candidate to re-upload, or restore the file from backup.",
      404,
      diagnostic,
      "MissingPrivateStorageReference",
    );
  }
  diagnostic.mimeType = document.mimeType || "application/octet-stream";
  const inline =
    !wantsDownload && PREVIEW_SAFE_MIME_TYPES.has(document.mimeType);
  diagnostic.inlineRequested = inline;

  let file;
  try {
    file = await readPrivateUpload(document.storageKey, document.provider, document);
    diagnostic.privateUploadReadSucceeded = true;
  } catch (error) {
    if (error instanceof ApplicantDocumentBlockedError) {
      await prisma.auditLog.create({ data: { applicationId, actorType: "admin", actorRef: adminSession.email, action: "Applicant document download blocked", metadata: { documentId: document.id, reason: "QUARANTINE_OR_SCAN_VERIFICATION" } } });
      return safeResponse("The file remains quarantined until the managed malware scan releases the exact version.", 423, diagnostic, error.name, "SECURITY_SCAN_PENDING");
    }
    const errorName = error instanceof Error ? error.name : "Error";
    const storageStatus = await privateUploadDiagnostic(document.storageKey, document.provider);
    console.warn("adminUploadedDocumentStorageUnavailable", {
      adminAuthenticated: diagnostic.adminAuthenticated,
      applicationIdPresent: diagnostic.applicationIdPresent,
      documentIdPresent: diagnostic.documentIdPresent,
      uploadedDocumentFound: diagnostic.uploadedDocumentFound,
      provider: storageStatus.provider,
      storageKeyPresent: storageStatus.storageKeyPresent,
      privateUploadRootConfigured: storageStatus.privateUploadRootConfigured,
      resolvedPrivateUploadRoot: storageStatus.resolvedPrivateUploadRoot,
      localPrivateStorageAvailable: storageStatus.localPrivateStorageAvailable,
      fileExists: storageStatus.fileExists,
      privateUploadReadSucceeded: false,
      responseStatus: errorName === "ENOENT" ? 404 : 500,
      errorName,
    });
    const status = errorName === "ENOENT" ? 404 : 500;
    return safeResponse(
      status === 404
        ? "Stored file missing from private storage. The upload record exists, but the file is not available on this server. Ask the candidate to re-upload, or restore the file from backup."
        : "Temporary document download error",
      status,
      diagnostic,
      errorName,
    );
  }

  if (stage2IdentitySubmissionId) {
    try {
      await prisma.$transaction((tx) => recordStage2IdentityInspection(tx, {
        organizationId: adminSession.organizationId, applicationId, actorUserId: adminSession.id,
        uploadedDocumentId: document.id, expectedSubmissionId: stage2IdentitySubmissionId,
        storageVersionId: document.storageVersionId, checksum: document.checksum,
      }), { isolationLevel: "Serializable" });
    } catch (error) {
      const conflict = error as { code?: string };
      if (error instanceof RecruitmentDocumentInspectionError) {
        return safeResponse(error.message, documentInspectionIssueStatus(error.issue), diagnostic, error.name, error.issue);
      }
      if (error instanceof StageSubmissionChangedError) {
        return safeResponse(error.message, 409, diagnostic, error.name, "SUBMISSION_CHANGED");
      }
      if (conflict.code === "P2034") {
        return safeResponse("The application changed while the file was being reviewed. Reload and inspect the current version.", 409, diagnostic, "ConcurrentApplicationChange", "SUBMISSION_CHANGED");
      }
      const issue = error instanceof StageAuthorityError ? "REVIEW_AUTHORIZATION_REQUIRED" : "SYSTEM_FAILURE";
      return safeResponse(
        issue === "REVIEW_AUTHORIZATION_REQUIRED"
          ? "Your current role or recruitment assignment does not authorize this review."
          : "The document verification service encountered an unexpected error. No inspection was recorded.",
        documentInspectionIssueStatus(issue), diagnostic, error instanceof Error ? error.name : "IdentityInspectionError", issue,
      );
    }
  }
  if (inspectionHandoverId) {
    try {
      await prisma.$transaction((tx) => recordApplicantDocumentRead(tx, {
        organizationId: adminSession.organizationId, handoverId: inspectionHandoverId,
        uploadedDocumentId: document.id, documentVersion: handoverVersion, actorUserId: adminSession.id,
      }, document), { isolationLevel: "Serializable" });
    } catch (error) {
      if (error instanceof DocumentInspectionBlocked) return safeResponse(error.message, documentInspectionIssueStatus(error.issue), diagnostic, error.name, error.issue);
      if (error instanceof StageSubmissionChangedError) return safeResponse(error.message, 409, diagnostic, error.name, "SUBMISSION_CHANGED");
      const issue = error instanceof StageAuthorityError ? "REVIEW_AUTHORIZATION_REQUIRED" : "SYSTEM_FAILURE";
      return safeResponse(issue === "REVIEW_AUTHORIZATION_REQUIRED" ? "Your current role or HR assignment does not authorize this inspection." : "The document inspection could not be recorded because of a service error.", documentInspectionIssueStatus(issue), diagnostic, error instanceof Error ? error.name : "DocumentInspectionError", issue);
    }
  }

  const filename = sanitizeDownloadFilename(document.fileName);

  await prisma.auditLog.create({
    data: {
      applicationId,
      actorType: "admin",
      actorRef: adminSession.email,
      action: inline
        ? "Admin viewed uploaded document"
        : "Admin downloaded uploaded document",
      metadata: {
        documentId: document.id,
        disposition: inline ? "inline" : "attachment",
      },
    },
  });

  logDiagnostic({ ...diagnostic, responseStatus: 200 });
  return new NextResponse(file.buffer, {
    headers: {
      "Content-Type": document.mimeType || "application/octet-stream",
      "Content-Length": String(file.sizeBytes),
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
