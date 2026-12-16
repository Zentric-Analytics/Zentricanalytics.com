import { Prisma } from "@prisma/client";
import { appendHrAudit } from "@/lib/hr/audit";
import { privateUploadVersionDiagnostic } from "@/lib/storage";
import { assertRecruitmentStageAccess } from "./stage-access";
import { assertStageSubmissionSnapshot, StageSubmissionChangedError } from "./stage-submission-guard";
import { hasCurrentPrimaryAdminAuthority } from "../permissions/primary-admin";
import { StageAuthorityError } from "./stage-authority-error";
import { documentInspectionIssueMessage, type DocumentInspectionIssue, RecruitmentDocumentInspectionError } from "./document-inspection-readiness";
import { resolveStage2IdentityExpiry } from "./stage2-identity-expiry";

export { resolveStage2IdentityExpiry };

type Tx = Prisma.TransactionClient;
type Scope = { organizationId: string; applicationId: string };

export const stage2IdentityInspectionAction = "hr.recruitment.stage2_identity_document_inspected";
export const stage2IdentityDecisionAction = "hr.recruitment.stage2_identity_verification_decided";

export class Stage2IdentityEvidenceBlocked extends Error {}

type Stage2Document = {
  id: string;
  status: string;
  stageId: string;
  stageOrder: number;
  version: number;
  payload: Prisma.JsonValue;
  applicationId: string;
  organizationId: string | null;
  currentStageOrder: number;
  applicationStatus: string;
  recruitmentStatus: string | null;
  applicantId: string;
  documentLinkId: string;
  documentLinkStatus: string;
  documentId: string;
  documentKind: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  provider: string;
  restricted: boolean;
  storageBucket: string | null;
  storageKey: string;
  storageVersionId: string | null;
  storageEtag: string | null;
  checksum: string | null;
  scanStatus: string;
  scanCompletedAt: Date | null;
  scanProvider: string | null;
  providerScanEventId: string | null;
  providerScanStatus: string | null;
  releasedAt: Date | null;
};

export type Stage2IdentityVerificationView = {
  status: "VERIFIED" | "NOT_VERIFIED" | "NOT_REVIEWED" | "STALE" | "EXPIRED" | "UNAVAILABLE";
  documentId?: string;
  documentLinkId?: string;
  documentKind?: string;
  fileName?: string;
  mimeType?: string;
  sizeBytes?: number;
  storageVersionId?: string;
  checksum?: string;
  expiresAt?: Date | null;
  verificationEventId?: string;
  reviewedByUserId?: string;
  verifiedAt?: Date;
  reviewedByEmail?: string | null;
  source?: "STAGE2_REVIEW" | "HISTORICAL_RECONCILIATION";
};

export type Stage2IdentityVerificationHistory = {
  eventId: string;
  documentId: string;
  documentKind: string;
  inspectedAt?: Date;
  decision: "VERIFIED" | "NOT_VERIFIED";
  recordedAt: Date;
  reviewerEmail: string | null;
  source: "STAGE2_REVIEW" | "HISTORICAL_RECONCILIATION";
};

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

function documentIsIdentityEvidence(document: Stage2Document) {
  return document.stageOrder === 2 &&
    ["Stage 2 Primary ID Document", "Stage 2 Secondary ID Document"].includes(document.documentKind);
}

function managedCleanDocument(document: Stage2Document) {
  return document.provider === "aws-s3" && document.restricted && Boolean(document.storageBucket) &&
    document.storageKey.startsWith("quarantine/applicants/") && Boolean(document.storageVersionId) &&
    document.storageVersionId !== "null" && Boolean(document.storageEtag) && Boolean(document.checksum) &&
    document.scanStatus === "CLEAN" && document.scanProvider === "aws-guardduty-s3" &&
    document.providerScanStatus === "NO_THREATS_FOUND" && Boolean(document.providerScanEventId) &&
    Boolean(document.releasedAt) && Boolean(document.scanCompletedAt);
}

function custodyIssue(document: Stage2Document): DocumentInspectionIssue | null {
  if (document.provider !== "aws-s3" || !document.restricted || !document.storageBucket ||
      !document.storageKey.startsWith("quarantine/applicants/") || !document.storageVersionId ||
      document.storageVersionId === "null" || !document.storageEtag || !document.checksum) {
    return "STORAGE_CUSTODY_INCOMPLETE";
  }
  if (document.scanStatus !== "CLEAN" || document.scanProvider !== "aws-guardduty-s3" ||
      document.providerScanStatus !== "NO_THREATS_FOUND" || !document.providerScanEventId) {
    return ["QUARANTINED", "FAILED"].includes(document.scanStatus) ||
      document.providerScanStatus === "THREATS_FOUND" ? "SECURITY_SCAN_BLOCKED" : "SECURITY_SCAN_PENDING";
  }
  if (!document.releasedAt || !document.scanCompletedAt) return "SECURITY_SCAN_PENDING";
  return null;
}

function fingerprint(document: Stage2Document) {
  return {
    applicantId: document.applicantId,
    stageSubmissionId: document.id,
    applicantDocumentId: document.documentLinkId,
    applicantDocumentStatus: document.documentLinkStatus,
    uploadedDocumentId: document.documentId,
    storageVersionId: document.storageVersionId,
    storageEtag: document.storageEtag,
    checksum: document.checksum,
    scanCompletedAt: document.scanCompletedAt?.toISOString() ?? null,
    providerScanEventId: document.providerScanEventId,
  };
}

async function latestStage2Documents(tx: Tx, scope: Scope) {
  const application = await tx.jobApplication.findFirst({
    where: { id: scope.applicationId, organizationId: scope.organizationId, deletedAt: null },
    select: { id: true, organizationId: true, applicantId: true, status: true, recruitmentStatus: true, currentStageOrder: true },
  });
  if (!application) throw new StageAuthorityError("The scoped recruitment application is unavailable.");
  const stage = await tx.hiringStage.findFirst({
    where: { applicationId: application.id, stageOrder: 2 },
    select: { id: true, stageOrder: true, status: true, submissions: {
      orderBy: [{ version: "desc" }, { createdAt: "desc" }], take: 1,
      select: { id: true, version: true, status: true, payload: true, documents: {
        select: { id: true, status: true, uploadedDocument: {
          select: { id: true, kind: true, fileName: true, mimeType: true, sizeBytes: true, provider: true,
            restricted: true, storageBucket: true, storageKey: true, storageVersionId: true, storageEtag: true,
            checksum: true, scanStatus: true, scanCompletedAt: true, scanProvider: true,
            providerScanEventId: true, providerScanStatus: true, releasedAt: true },
        } },
      } },
    } },
  });
  const submission = stage?.submissions[0];
  if (!stage || !submission) return { application, stage, submission: null, documents: [] as Stage2Document[] };
  const documents: Stage2Document[] = submission.documents.flatMap((link) => {
    const doc = link.uploadedDocument;
    if (!doc) return [];
    return [{
      id: submission.id, status: stage.status, stageId: stage.id, stageOrder: stage.stageOrder,
      version: submission.version, payload: submission.payload, applicationId: application.id,
      organizationId: application.organizationId, currentStageOrder: application.currentStageOrder,
      applicationStatus: application.status, recruitmentStatus: application.recruitmentStatus,
      applicantId: application.applicantId, documentLinkId: link.id, documentLinkStatus: link.status,
      documentId: doc.id, documentKind: doc.kind, fileName: doc.fileName, mimeType: doc.mimeType,
      sizeBytes: doc.sizeBytes, provider: doc.provider, restricted: doc.restricted, storageBucket: doc.storageBucket,
      storageKey: doc.storageKey, storageVersionId: doc.storageVersionId, storageEtag: doc.storageEtag,
      checksum: doc.checksum, scanStatus: doc.scanStatus, scanCompletedAt: doc.scanCompletedAt,
      scanProvider: doc.scanProvider, providerScanEventId: doc.providerScanEventId,
      providerScanStatus: doc.providerScanStatus, releasedAt: doc.releasedAt,
    }];
  });
  return { application, stage, submission, documents };
}

async function assertReviewer(tx: Tx, input: Scope & { actorUserId: string; expectedSubmissionId: string }) {
  // Keep the Stage 2 evidence snapshot separate from the authorization scope.
  // A historical Stage 2 review may use Stage 6 reviewer authority, but its
  // submission ID must never be interpreted as a Stage 6 submission ID.
  const authorizationScope = {
    organizationId: input.organizationId,
    applicationId: input.applicationId,
    actorUserId: input.actorUserId,
  };
  const primaryAdmin = await hasCurrentPrimaryAdminAuthority(tx, authorizationScope, "document.verify");
  const grants = primaryAdmin ? [{ id: "primary-admin" }] : await tx.$queryRaw<{ id: string }[]>`
    SELECT ur.id FROM "HrUserRole" ur
    JOIN "HrUser" u ON u.id = ur."userId" AND u."organizationId" = ${input.organizationId}
    JOIN "HrRole" r ON r.id = ur."roleId" AND r."organizationId" = u."organizationId"
    JOIN "HrRolePermission" rp ON rp."roleId" = r.id
    JOIN "HrPermission" p ON p.id = rp."permissionId" AND p."organizationId" = u."organizationId"
    WHERE ur."userId" = ${authorizationScope.actorUserId} AND ur."revokedAt" IS NULL
      AND u.status = 'ACTIVE' AND u."deletedAt" IS NULL AND p.key = 'document.verify'
    FOR SHARE OF u, ur, r, rp, p`;
  if (!grants.length) throw new StageAuthorityError("Current document verification authority is required.");
  const { application } = await latestStage2Documents(tx, authorizationScope);
  if (application.currentStageOrder === 2) {
    await assertRecruitmentStageAccess(tx, { ...authorizationScope, stage: 2 });
  } else if (application.currentStageOrder >= 3 && application.currentStageOrder <= 8 &&
      !["Hired", "Rejected", "Withdrawn"].includes(application.status) &&
      !["HIRED", "REJECTED", "WITHDRAWN"].includes(application.recruitmentStatus ?? "")) {
    await assertRecruitmentStageAccess(tx, { ...authorizationScope, stage: 6 });
  } else {
    throw new StageAuthorityError("This Stage 2 identity record is closed to verification changes.");
  }
  // Historical identity evidence always belongs to Stage 2, independent of
  // the current recruitment stage used to establish reviewer authority.
  await assertStageSubmissionSnapshot(tx, {
    applicationId: authorizationScope.applicationId,
    organizationId: authorizationScope.organizationId,
    stage: 2,
    expectedSubmissionId: input.expectedSubmissionId,
  });
}

async function currentDocument(tx: Tx, scope: Scope & { uploadedDocumentId: string; expectedSubmissionId?: string }) {
  const { stage, submission, documents } = await latestStage2Documents(tx, scope);
  if (!stage || !submission) throw new RecruitmentDocumentInspectionError("CURRENT_SUBMISSION_REQUIRED");
  if (scope.expectedSubmissionId && scope.expectedSubmissionId !== submission.id) {
    throw new RecruitmentDocumentInspectionError("SUBMISSION_CHANGED");
  }
  const document = documents.find((item) => item.documentId === scope.uploadedDocumentId);
  if (!document || !documentIsIdentityEvidence(document)) throw new RecruitmentDocumentInspectionError("DOCUMENT_NOT_CURRENT");
  if (document.documentLinkStatus !== "Submitted") throw new RecruitmentDocumentInspectionError("DOCUMENT_NOT_SUBMITTED");
  const issue = custodyIssue(document);
  if (issue) throw new RecruitmentDocumentInspectionError(issue);
  return document;
}

export type Stage2IdentityInspectionReadiness =
  | { status: "READY"; message: string }
  | { status: DocumentInspectionIssue; message: string };

export async function stage2IdentityInspectionReadiness(tx: Tx, input: Scope & {
  actorUserId: string; uploadedDocumentId: string; expectedSubmissionId: string;
  storageVersionId?: string | null; checksum?: string | null;
}, options: { checkAvailability?: boolean } = {}): Promise<Stage2IdentityInspectionReadiness> {
  try {
    await assertReviewer(tx, input);
    const document = await currentDocument(tx, input);
    if (input.storageVersionId !== undefined && input.storageVersionId !== document.storageVersionId ||
        input.checksum !== undefined && input.checksum !== document.checksum) {
      throw new RecruitmentDocumentInspectionError("DOCUMENT_VERSION_CHANGED");
    }
    if (options.checkAvailability) {
      const available = await privateUploadVersionDiagnostic(document.storageKey, document.provider, document, document.sizeBytes);
      if (!available.fileExists) {
        throw new RecruitmentDocumentInspectionError(available.issue ?? "DOCUMENT_UNAVAILABLE");
      }
    }
    return { status: "READY", message: "The exact current identity file is ready for authorized inspection." };
  } catch (error) {
    if (error instanceof RecruitmentDocumentInspectionError) {
      return { status: error.issue, message: documentInspectionIssueMessage(error.issue) };
    }
    if (error instanceof StageSubmissionChangedError) {
      return { status: "SUBMISSION_CHANGED", message: documentInspectionIssueMessage("SUBMISSION_CHANGED") };
    }
    if (error instanceof StageAuthorityError) {
      return { status: "REVIEW_AUTHORIZATION_REQUIRED", message: documentInspectionIssueMessage("REVIEW_AUTHORIZATION_REQUIRED") };
    }
    return { status: "SYSTEM_FAILURE", message: documentInspectionIssueMessage("SYSTEM_FAILURE") };
  }
}

async function requireStage2IdentityInspectionReady(tx: Tx, input: Scope & {
  actorUserId: string; uploadedDocumentId: string; expectedSubmissionId: string;
  storageVersionId?: string | null; checksum?: string | null;
}) {
  const readiness = await stage2IdentityInspectionReadiness(tx, input);
  if (readiness.status !== "READY") throw new RecruitmentDocumentInspectionError(readiness.status);
  return currentDocument(tx, input);
}

export async function recordStage2IdentityInspection(tx: Tx, input: Scope & {
  actorUserId: string; uploadedDocumentId: string; expectedSubmissionId: string;
  storageVersionId?: string | null; checksum?: string | null;
}) {
  await tx.$queryRaw`SELECT id FROM "JobApplication" WHERE id = ${input.applicationId} AND "organizationId" = ${input.organizationId} FOR UPDATE`;
  const document = await requireStage2IdentityInspectionReady(tx, input);
  return appendHrAudit(tx, {
    organizationId: input.organizationId, actorUserId: input.actorUserId, entityType: "JobApplication",
    entityId: input.applicationId, action: stage2IdentityInspectionAction,
    newValues: { ...fingerprint(document), sourceStage: 2 },
    reason: "Authorized reviewer opened the exact current Stage 2 identity document for review.",
  });
}

export async function recordStage2IdentityDecision(tx: Tx, input: Scope & {
  actorUserId: string; uploadedDocumentId: string; expectedSubmissionId: string; decision: "VERIFIED" | "NOT_VERIFIED";
  reason: string; expiryDate?: string; noExpiry: boolean; qualifiedReviewer: boolean;
}) {
  await tx.$queryRaw`SELECT id FROM "JobApplication" WHERE id = ${input.applicationId} AND "organizationId" = ${input.organizationId} FOR UPDATE`;
  const document = await requireStage2IdentityInspectionReady(tx, input);
  if (!input.qualifiedReviewer || input.reason.trim().length < 10) {
    throw new StageAuthorityError("Confirm reviewer qualification and record a case-specific reason of at least 10 characters.");
  }
  const inspections = await tx.hrAuditEvent.findMany({
    where: { organizationId: input.organizationId, entityType: "JobApplication", entityId: input.applicationId,
      actorUserId: input.actorUserId, action: stage2IdentityInspectionAction },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50,
    select: { id: true, createdAt: true, newValues: true },
  });
  const expected = fingerprint(document);
  const inspection = inspections.find((event) => {
    const values = object(event.newValues);
    return Object.entries(expected).every(([key, value]) => values[key] === value);
  });
  if (!inspection) throw new StageAuthorityError("Open the exact current identity document before recording its verification decision.");

  const expiresAt = resolveStage2IdentityExpiry(input.decision, input.expiryDate, input.noExpiry);
  const decision = await appendHrAudit(tx, {
    organizationId: input.organizationId, actorUserId: input.actorUserId, entityType: "JobApplication",
    entityId: input.applicationId, action: stage2IdentityDecisionAction,
    previousValues: { status: "PENDING_REVIEW" },
    newValues: { ...expected, sourceStage: 2, sourceMode: document.currentStageOrder === 2 ? "STAGE2_REVIEW" : "HISTORICAL_RECONCILIATION",
      decision: input.decision, expiresAt: expiresAt?.toISOString() ?? null, inspectionEventId: inspection.id },
    reason: input.reason.trim(),
  });

  const handover = await tx.hrRecruitmentHandover.findFirst({
    where: { organizationId: input.organizationId, applicationId: input.applicationId },
    select: { id: true },
  });
  if (handover) {
    const definition = await tx.hrRecruitmentRequirementDefinition.findFirst({
      where: { organizationId: input.organizationId, key: "IDENTITY" }, select: { id: true },
    });
    const requirement = definition && await tx.hrRecruitmentRequirement.findUnique({
      where: { handoverId_definitionId: { handoverId: handover.id, definitionId: definition.id } },
      select: { id: true, version: true },
    });
    if (requirement) {
      const changed = await tx.hrRecruitmentRequirement.updateMany({
        where: { id: requirement.id, handoverId: handover.id, version: requirement.version },
        data: { status: input.decision === "VERIFIED" ? "VERIFIED" : "UNDER_REVIEW", evaluatedAt: decision.createdAt,
          evaluatedById: input.actorUserId, expiresAt, evidence: input.decision === "VERIFIED" ? {
            sourceStage: 2, sourceMode: document.currentStageOrder === 2 ? "STAGE2_REVIEW" : "HISTORICAL_RECONCILIATION",
            verificationEventId: decision.id, ...expected,
          } : Prisma.JsonNull, version: { increment: 1 } },
      });
      if (changed.count !== 1) throw new Error("The identity requirement changed. Reload before continuing.");
      await appendHrAudit(tx, { organizationId: input.organizationId, actorUserId: input.actorUserId,
        entityType: "HrRecruitmentRequirement", entityId: requirement.id,
        action: "hr.recruitment.requirement.identity_carried_forward",
        newValues: { status: input.decision === "VERIFIED" ? "VERIFIED" : "UNDER_REVIEW", sourceStage: 2,
          verificationEventId: decision.id, requirementVersion: requirement.version + 1 },
        reason: "Stage 2 identity decision reconciled to the current HR handover without creating a second verification." });
    }
  }
  return { decision, expiresAt, document };
}

export async function currentStage2IdentityVerification(tx: Tx, scope: Scope, options: { checkAvailability?: boolean } = {}): Promise<{
  status: Stage2IdentityVerificationView["status"];
  documents: Stage2IdentityVerificationView[];
  verification: Stage2IdentityVerificationView | null;
  history: Stage2IdentityVerificationHistory[];
  applicantId?: string;
  stageSubmissionId?: string;
}> {
  const { application, submission, documents } = await latestStage2Documents(tx, scope);
  if (!submission) return { status: "NOT_REVIEWED", documents: [], verification: null, history: [] };
  const ids = documents.filter(documentIsIdentityEvidence);
  const events = await tx.hrAuditEvent.findMany({
    where: { organizationId: scope.organizationId, entityType: "JobApplication", entityId: scope.applicationId,
      action: stage2IdentityDecisionAction },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 100,
    select: { id: true, actorUserId: true, createdAt: true, newValues: true },
  });
  const actorIds = events.map((event) => event.actorUserId).filter((id): id is string => Boolean(id));
  const users = actorIds.length ? await tx.hrUser.findMany({ where: { id: { in: actorIds } }, select: { id: true, email: true } }) : [];
  const inspectionEvents = await tx.hrAuditEvent.findMany({
    where: { organizationId: scope.organizationId, entityType: "JobApplication", entityId: scope.applicationId,
      action: stage2IdentityInspectionAction },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 200,
    select: { actorUserId: true, createdAt: true, newValues: true },
  });
  const history = events.flatMap((event): Stage2IdentityVerificationHistory[] => {
    const values = object(event.newValues);
    const document = ids.find(item => item.documentId === values.uploadedDocumentId);
    if (!document || values.sourceStage !== 2 || (values.decision !== "VERIFIED" && values.decision !== "NOT_VERIFIED")) return [];
    const expectedFingerprint = fingerprint(document);
    const inspection = inspectionEvents.find(item => item.actorUserId === event.actorUserId && item.createdAt <= event.createdAt &&
      Object.entries(expectedFingerprint).every(([key, value]) => object(item.newValues)[key] === value));
    return [{ eventId: event.id, documentId: document.documentId, documentKind: document.documentKind,
      inspectedAt: inspection?.createdAt,
      decision: values.decision, recordedAt: event.createdAt,
      reviewerEmail: users.find(user => user.id === event.actorUserId)?.email ?? null,
      source: values.sourceMode === "HISTORICAL_RECONCILIATION" ? "HISTORICAL_RECONCILIATION" : "STAGE2_REVIEW" }];
  });
  const results: Stage2IdentityVerificationView[] = [];
  for (const document of ids) {
    const expected = fingerprint(document);
    const latest = events.find((event) => {
      const values = object(event.newValues);
      return values.sourceStage === 2 && values.stageSubmissionId === submission.id && values.uploadedDocumentId === document.documentId;
    });
    const values = object(latest?.newValues);
    const fingerprintMatches = Object.entries(expected).every(([key, value]) => values[key] === value);
    let status: Stage2IdentityVerificationView["status"] = !latest ? "NOT_REVIEWED" : "STALE";
    if (latest && fingerprintMatches && document.documentLinkStatus === "Submitted" && values.decision === "VERIFIED") {
      const expiresAt = typeof values.expiresAt === "string" ? new Date(values.expiresAt) : null;
      if (typeof values.expiresAt === "string" && (!expiresAt || !Number.isFinite(expiresAt.getTime()))) status = "STALE";
      else if (expiresAt && expiresAt <= new Date()) status = "EXPIRED";
      else if (!managedCleanDocument(document)) status = "UNAVAILABLE";
      else {
        const inspectionEventId = typeof values.inspectionEventId === "string" ? values.inspectionEventId : "";
        const inspection = inspectionEventId ? await tx.hrAuditEvent.findFirst({
          where: { id: inspectionEventId, organizationId: scope.organizationId,
            entityType: "JobApplication", entityId: scope.applicationId,
            actorUserId: latest.actorUserId, action: stage2IdentityInspectionAction },
          select: { id: true, createdAt: true, newValues: true },
        }) : null;
        const inspectedValues = object(inspection?.newValues);
        const inspectionMatches = Boolean(inspection && inspectedValues.sourceStage === 2 && inspection.createdAt <= latest.createdAt &&
          Object.entries(expected).every(([key, value]) => inspectedValues[key] === value));
        if (!inspectionMatches) status = "STALE";
        else if (options.checkAvailability) {
        const available = await privateUploadVersionDiagnostic(document.storageKey, document.provider, document, document.sizeBytes);
        status = available.fileExists ? "VERIFIED" : "UNAVAILABLE";
        } else status = "VERIFIED";
      }
      results.push({ status, documentId: document.documentId, documentLinkId: document.documentLinkId,
        documentKind: document.documentKind, fileName: document.fileName, mimeType: document.mimeType,
        sizeBytes: document.sizeBytes, storageVersionId: document.storageVersionId ?? undefined,
        checksum: document.checksum ?? undefined, expiresAt, verificationEventId: latest.id,
        reviewedByUserId: latest.actorUserId ?? undefined, verifiedAt: latest.createdAt,
        reviewedByEmail: users.find((user) => user.id === latest.actorUserId)?.email ?? null,
        source: values.sourceMode === "HISTORICAL_RECONCILIATION" ? "HISTORICAL_RECONCILIATION" : "STAGE2_REVIEW" });
    } else {
      if (latest && fingerprintMatches && document.documentLinkStatus === "Submitted" && values.decision === "NOT_VERIFIED") status = "NOT_VERIFIED";
      results.push({ status, documentId: document.documentId, documentLinkId: document.documentLinkId,
        documentKind: document.documentKind, fileName: document.fileName, mimeType: document.mimeType,
        sizeBytes: document.sizeBytes });
    }
  }
  const valid = results.find((result) => result.status === "VERIFIED");
  return { status: valid?.status ?? results[0]?.status ?? "NOT_REVIEWED", documents: results,
    verification: valid ?? null, history, applicantId: application.applicantId, stageSubmissionId: submission.id };
}

export async function requireCurrentStage2IdentityVerification(tx: Tx, scope: Scope) {
  const result = await currentStage2IdentityVerification(tx, scope, { checkAvailability: true });
  if (!result.verification) {
    const reason = result.status === "EXPIRED" ? "The current Stage 2 identity verification has expired."
      : result.status === "UNAVAILABLE" ? "The verified Stage 2 identity file is unavailable or no longer has clean current custody."
        : "An authorized reviewer must inspect and formally verify a current Stage 2 identity document.";
    throw new Stage2IdentityEvidenceBlocked(reason);
  }
  return result.verification;
}

export async function carryForwardStage2Identity(tx: Tx, scope: Scope & { handoverId: string }) {
  const readiness = await currentStage2IdentityVerification(tx, scope);
  if (!readiness.verification) return false;
  const definition = await tx.hrRecruitmentRequirementDefinition.findFirst({
    where: { organizationId: scope.organizationId, key: "IDENTITY" }, select: { id: true },
  });
  const requirement = definition ? await tx.hrRecruitmentRequirement.findUnique({
    where: { handoverId_definitionId: { handoverId: scope.handoverId, definitionId: definition.id } },
    select: { id: true, version: true, status: true, evidence: true },
  }) : null;
  if (!requirement) return false;
  const existingEvidence = object(requirement.evidence);
  if (requirement.status === "VERIFIED" && existingEvidence.verificationEventId === readiness.verification.verificationEventId) return true;
  const changed = await tx.hrRecruitmentRequirement.updateMany({
    where: { id: requirement.id, version: requirement.version },
    data: { status: "VERIFIED", evaluatedAt: readiness.verification.verifiedAt,
      evaluatedById: readiness.verification.reviewedByUserId,
      expiresAt: readiness.verification.expiresAt ?? null,
      evidence: { sourceStage: 2, sourceMode: readiness.verification.source,
        verificationEventId: readiness.verification.verificationEventId,
        stageSubmissionId: readiness.stageSubmissionId,
        applicantDocumentId: readiness.verification.documentLinkId,
        uploadedDocumentId: readiness.verification.documentId,
        storageVersionId: readiness.verification.storageVersionId,
        checksum: readiness.verification.checksum,
        expiresAt: readiness.verification.expiresAt?.toISOString() ?? null },
      version: { increment: 1 } },
  });
  if (changed.count !== 1) throw new Error("The handover identity requirement changed during carry-forward.");
  await appendHrAudit(tx, { organizationId: scope.organizationId,
    actorUserId: readiness.verification.reviewedByUserId, entityType: "HrRecruitmentRequirement",
    entityId: requirement.id, action: "hr.recruitment.requirement.identity_carried_forward",
    previousValues: { status: requirement.status, version: requirement.version },
    newValues: { status: "VERIFIED", version: requirement.version + 1, sourceStage: 2,
      verificationEventId: readiness.verification.verificationEventId },
    reason: "Current Stage 2 identity evidence carried into the handover without a second human verification." });
  return true;
}
