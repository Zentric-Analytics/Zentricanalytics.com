import type { Prisma } from "@prisma/client";
import { appendHrAudit } from "../audit";
import { assertRecruitmentStageAccess } from "./stage-access";
import { privateUploadVersionDiagnostic } from "@/lib/storage";
import { RecruitmentDocumentInspectionError, type DocumentInspectionIssue, documentInspectionIssueMessage } from "./document-inspection-readiness";
import { hasCurrentPrimaryAdminAuthority } from "../permissions/primary-admin";

export class DocumentInspectionBlocked extends Error {
  constructor(message: string, readonly issue: DocumentInspectionIssue = "DOCUMENT_NOT_CURRENT") { super(message); this.name = "DocumentInspectionBlocked"; }
}

type InspectionScope = {
  organizationId: string;
  handoverId: string;
  uploadedDocumentId: string;
  documentVersion: number;
};
type InspectionActor = InspectionScope & { actorUserId: string };

export async function currentReleasedApplicantDocument(tx: Prisma.TransactionClient, input: InspectionScope) {
  const handover = await tx.hrRecruitmentHandover.findFirstOrThrow({
    where: { id: input.handoverId, organizationId: input.organizationId },
  });
  const document = await tx.uploadedDocument.findFirstOrThrow({
    where: {
      id: input.uploadedDocumentId, applicationId: handover.applicationId,
      application: { organizationId: input.organizationId, deletedAt: null },
    },
    include: { applicantDocuments: { select: { submission: { select: { id: true, stageId: true } } } } },
  });
  if (document.provider !== "aws-s3" || !document.restricted || !document.storageBucket ||
      !document.storageKey.startsWith("quarantine/applicants/") || !document.storageVersionId ||
      document.storageVersionId === "null" || !document.storageEtag || !document.checksum ||
      document.scanStatus !== "CLEAN" || document.scanProvider !== "aws-guardduty-s3" ||
      document.providerScanStatus !== "NO_THREATS_FOUND" || !document.providerScanEventId ||
      !document.releasedAt || !document.scanCompletedAt) {
    const issue: DocumentInspectionIssue = document.scanStatus === "QUARANTINED" || document.scanStatus === "FAILED" || document.providerScanStatus === "THREATS_FOUND"
      ? "SECURITY_SCAN_BLOCKED"
      : document.scanStatus !== "CLEAN" || !document.releasedAt || !document.scanCompletedAt
        ? "SECURITY_SCAN_PENDING" : "STORAGE_CUSTODY_INCOMPLETE";
    throw new DocumentInspectionBlocked(documentInspectionIssueMessage(issue), issue);
  }
  const reviews = await tx.hrRecruitmentDocumentReview.findMany({
    where: { handoverId: handover.id, uploadedDocumentId: document.id, reviewScope: "HR" },
  });
  if (reviews.some((review) => review.replacedById) ||
      (reviews.length && !reviews.some((review) => review.documentVersion === input.documentVersion)) ||
      (!reviews.length && input.documentVersion !== 1)) {
    throw new DocumentInspectionBlocked(documentInspectionIssueMessage("DOCUMENT_VERSION_CHANGED"), "DOCUMENT_VERSION_CHANGED");
  }
  const links = document.applicantDocuments.map(({ submission }) => submission);
  if (links.length) {
    const latest = await tx.stageSubmission.findMany({
      where: { stageId: { in: links.map(({ stageId }) => stageId) } },
      distinct: ["stageId"], orderBy: [{ stageId: "asc" }, { version: "desc" }],
      select: { id: true },
    });
    if (!latest.some(({ id }) => links.some((link) => link.id === id))) {
      throw new DocumentInspectionBlocked(documentInspectionIssueMessage("DOCUMENT_NOT_CURRENT"), "DOCUMENT_NOT_CURRENT");
    }
  }
  return { handover, document, storageVersionId: document.storageVersionId, checksum: document.checksum };
}

async function assertInspectionActor(tx: Prisma.TransactionClient, input: InspectionActor, applicationId: string) {
  await assertRecruitmentStageAccess(tx, { ...input, applicationId, stage: 6 });
  if (await hasCurrentPrimaryAdminAuthority(tx, input, "document.verify")) return;
  const permission = await tx.hrUserRole.findFirst({
    where: { userId: input.actorUserId, revokedAt: null, role: {
      organizationId: input.organizationId,
      permissions: { some: { permission: { organizationId: input.organizationId, key: "document.verify" } } },
    } },
    select: { id: true },
  });
  if (!permission) throw new DocumentInspectionBlocked(documentInspectionIssueMessage("REVIEW_AUTHORIZATION_REQUIRED"), "REVIEW_AUTHORIZATION_REQUIRED");
}

export type ApplicantDocumentInspectionReadiness = { status: "READY"; message: string } | { status: DocumentInspectionIssue; message: string };

export async function applicantDocumentInspectionReadiness(tx: Prisma.TransactionClient, input: InspectionActor): Promise<ApplicantDocumentInspectionReadiness> {
  try {
    const handover = await tx.hrRecruitmentHandover.findFirstOrThrow({ where: { id: input.handoverId, organizationId: input.organizationId }, select: { applicationId: true } });
    await assertInspectionActor(tx, input, handover.applicationId);
    const current = await currentReleasedApplicantDocument(tx, input);
    const available = await privateUploadVersionDiagnostic(current.document.storageKey, current.document.provider, current.document, current.document.sizeBytes);
    if (!available.fileExists) throw new DocumentInspectionBlocked(documentInspectionIssueMessage(available.issue ?? "DOCUMENT_UNAVAILABLE"), available.issue ?? "DOCUMENT_UNAVAILABLE");
    return { status: "READY", message: "The exact current released file is available for assigned HR inspection." };
  } catch (error) {
    const issue = error instanceof DocumentInspectionBlocked ? error.issue : error instanceof RecruitmentDocumentInspectionError ? error.issue : error instanceof Error && error.name === "StageAuthorityError" ? "REVIEW_AUTHORIZATION_REQUIRED" : "SYSTEM_FAILURE";
    return { status: issue, message: documentInspectionIssueMessage(issue) };
  }
}

/** Called only after the protected upload route reads and validates the exact object bytes. */
export async function recordApplicantDocumentRead(tx: Prisma.TransactionClient, input: InspectionActor, read: {
  storageVersionId?: string | null; checksum?: string | null;
}) {
  const current = await currentReleasedApplicantDocument(tx, input);
  await assertInspectionActor(tx, input, current.handover.applicationId);
  if (current.storageVersionId !== read.storageVersionId || current.checksum !== read.checksum) {
    throw new DocumentInspectionBlocked(documentInspectionIssueMessage("DOCUMENT_VERSION_CHANGED"), "DOCUMENT_VERSION_CHANGED");
  }
  const { organizationId, handoverId, uploadedDocumentId, documentVersion, actorUserId } = input;
  return tx.hrRecruitmentDocumentInspection.upsert({
    where: { handoverId_uploadedDocumentId_documentVersion_actorUserId: {
      handoverId, uploadedDocumentId, documentVersion, actorUserId,
    } },
    create: { organizationId, handoverId, uploadedDocumentId, documentVersion, actorUserId,
      storageVersionId: current.storageVersionId, checksum: current.checksum },
    update: {},
  });
}

export async function confirmApplicantDocumentInspection(tx: Prisma.TransactionClient, input: InspectionActor) {
  const current = await currentReleasedApplicantDocument(tx, input);
  await assertInspectionActor(tx, input, current.handover.applicationId);
  const { organizationId, handoverId, uploadedDocumentId, documentVersion, actorUserId } = input;
  const read = await tx.hrRecruitmentDocumentInspection.findFirst({
    where: { organizationId, handoverId, uploadedDocumentId, documentVersion, actorUserId,
      storageVersionId: current.storageVersionId, checksum: current.checksum },
  });
  if (!read) throw new Error("Open and inspect the current released document before confirming.");
  const confirmed = await tx.hrRecruitmentDocumentInspection.updateMany({
    where: { id: read.id, confirmedAt: null }, data: { confirmedAt: new Date() },
  });
  if (!confirmed.count) return;
  await appendHrAudit(tx, {
    organizationId: input.organizationId, actorUserId: input.actorUserId,
    entityType: "HrRecruitmentDocumentInspection", entityId: read.id,
    action: "hr.recruitment.document.inspected",
    newValues: { documentVersion: input.documentVersion, uploadedDocumentId: input.uploadedDocumentId },
    reason: "Reviewer confirmed inspection after reading the exact released version",
  });
}

export async function requireCurrentDocumentInspection(tx: Prisma.TransactionClient, input: InspectionScope & {
  inspectionId?: string; actorUserId?: string;
}) {
  const { organizationId, handoverId, uploadedDocumentId, documentVersion, inspectionId, actorUserId } = input;
  const current = await currentReleasedApplicantDocument(tx, input);
  const inspection = await tx.hrRecruitmentDocumentInspection.findFirst({
    where: {
      organizationId, handoverId, uploadedDocumentId, documentVersion,
      ...(inspectionId && { id: inspectionId }), ...(actorUserId && { actorUserId }),
      confirmedAt: { not: null }, storageVersionId: current.storageVersionId, checksum: current.checksum,
    },
  });
  if (!inspection) throw new DocumentInspectionBlocked(documentInspectionIssueMessage("INSPECTION_REQUIRED"), "INSPECTION_REQUIRED");
  return { inspection, document: current.document };
}
