import type { Prisma } from "@prisma/client";
import { privateUploadVersionDiagnostic } from "@/lib/storage";

// Allow-list only the editable text fields. Never send stored ID numbers,
// signature or consent values back to the browser.
const prefillFields = [
  "fullLegalName", "dateOfBirth", "gender", "nationality", "stateOfOrigin", "stateOfResidence",
  "lga", "residentialAddress", "currentCity", "applicantPhoneCountryIso", "applicantPhoneNational",
  "email", "primaryIdType", "primaryIdIssuingAuthority", "primaryIdIssueDate", "primaryIdExpiryDate",
  "secondaryIdType", "secondaryIdIssuingAuthority", "secondaryIdIssueDate", "secondaryIdExpiryDate",
  "emergencyContactName", "emergencyContactRelationship", "emergencyContactPhoneCountryIso",
  "emergencyContactPhoneNational", "emergencyContactAddress",
] as const;

export const stage2DocumentKinds = {
  primaryIdDocument: "Stage 2 Primary ID Document",
  secondaryIdDocument: "Stage 2 Secondary ID Document",
  passportPhoto: "Stage 2 Passport/Profile Photo",
} as const;
const reuseControls = {
  primaryIdDocument: "reusePrimaryIdDocument",
  secondaryIdDocument: "reuseSecondaryIdDocument",
  passportPhoto: "reusePassportPhoto",
} as const;
type DocumentField = keyof typeof stage2DocumentKinds;
export type Stage2Correction = {
  submissionId: string;
  instructions: string | null;
  values: Partial<Record<typeof prefillFields[number], string>>;
  reusePrimary: boolean;
  reuseSecondary: boolean;
  reusePhoto: boolean;
};

export class Stage2CorrectionChanged extends Error {}
export class Stage2DocumentChanged extends Error {
  constructor(readonly field: DocumentField) { super("The previous document is unavailable."); }
}

/** Use only after authenticating the candidate. For writes, reload under the
 * application and stage locks. Only the server chooses eligible uploads. */
export async function loadStage2Correction(tx: Prisma.TransactionClient, applicationId: string, stageId: string,
  requested?: DocumentField[]) {
  const submission = await tx.stageSubmission.findFirst({
    where: { stageId, stage: { applicationId, stageOrder: 2, status: "Correction Requested" } },
    orderBy: { version: "desc" },
    select: {
      id: true, payload: true,
      stage: { select: { approvals: {
        orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1,
        select: { action: true, reviewedSubmissionId: true, candidateFacingNote: true },
      } } },
      documents: { where: { status: "Submitted", uploadedDocument: { applicationId, restricted: true } },
        select: { uploadedDocument: true } },
    },
  });
  if (!submission) return null;
  const decision = submission.stage.approvals[0];
  const instructions = decision?.action === "Correction Requested" && decision.reviewedSubmissionId === submission.id
    ? decision.candidateFacingNote : null;
  const payload = submission.payload;
  const values: Stage2Correction["values"] = {};
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    for (const field of prefillFields) {
      const value = payload[field];
      if (typeof value === "string") values[field] = value;
    }
  }

  const reusable: Partial<Record<DocumentField, string>> = {};
  const fields = requested ?? Object.keys(stage2DocumentKinds) as DocumentField[];
  await Promise.all(fields.map(async field => {
    const matches = submission.documents.filter(link => link.uploadedDocument.kind === stage2DocumentKinds[field]);
    if (matches.length !== 1) return;
    const file = matches[0].uploadedDocument;
    if (!file.providerScanEventId || !file.storageKey.startsWith("quarantine/applicants/")) return;
    // Fail closed if storage is unavailable. A replacement may still be supplied.
    const exact = await privateUploadVersionDiagnostic(file.storageKey, file.provider, file, file.sizeBytes)
      .catch(() => ({ fileExists: false }));
    if (exact.fileExists) reusable[field] = file.id;
  }));
  const view: Stage2Correction = {
    submissionId: submission.id, instructions, values,
    reusePrimary: Boolean(reusable.primaryIdDocument),
    reuseSecondary: Boolean(reusable.secondaryIdDocument),
    reusePhoto: Boolean(reusable.passportPhoto),
  };
  return { view, reusable };
}

export async function stage2CorrectionUploads(tx: Prisma.TransactionClient, applicationId: string,
  stage: { id: string; status: string }, form: FormData, replacements: string[]) {
  const expected = form.get("expectedCorrectionSubmissionId");
  const requested = (Object.keys(stage2DocumentKinds) as DocumentField[]).filter(field =>
    !replacements.includes(stage2DocumentKinds[field]) && form.get(reuseControls[field]) === "on");
  if (stage.status !== "Correction Requested") {
    if (expected || requested.length) throw new Stage2CorrectionChanged();
    return [];
  }
  const current = await loadStage2Correction(tx, applicationId, stage.id, requested);
  if (!current || !expected || expected !== current.view.submissionId) throw new Stage2CorrectionChanged();
  return requested.map(field => {
    const id = current.reusable[field];
    if (!id) throw new Stage2DocumentChanged(field);
    return id;
  });
}
