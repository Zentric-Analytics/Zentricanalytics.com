import type { Prisma } from "@prisma/client";
import { AdminDocumentActions } from "./AdminDocumentActions";

type Stage = Prisma.HiringStageGetPayload<{
  include: {
    approvals: true;
    submissions: { include: { signature: true; documents: { include: { uploadedDocument: true } } } };
  };
}>;

const details = [
  ["Full legal name", "fullLegalName"], ["Date of birth", "dateOfBirth"], ["Gender", "gender"],
  ["Nationality", "nationality"], ["State of origin", "stateOfOrigin"], ["State of residence", "stateOfResidence"],
  ["LGA", "lga"], ["Current city", "currentCity"], ["Residential address", "residentialAddress"],
  ["Phone", "applicantPhoneE164"], ["Email", "email"],
  ["Primary ID type", "primaryIdType"], ["Primary ID number", "primaryIdNumberMasked"],
  ["Issuing authority", "primaryIdIssuingAuthority"], ["Issue date", "primaryIdIssueDate"], ["Expiry date", "primaryIdExpiryDate"],
  ["Secondary ID type", "secondaryIdType"], ["Secondary ID number", "secondaryIdNumberMasked"],
  ["Secondary issuing authority", "secondaryIdIssuingAuthority"], ["Secondary issue date", "secondaryIdIssueDate"],
  ["Secondary expiry date", "secondaryIdExpiryDate"], ["Emergency contact", "emergencyContactName"],
  ["Relationship", "emergencyContactRelationship"], ["Emergency phone", "emergencyContactPhoneE164"],
  ["Emergency address", "emergencyContactAddress"], ["Accuracy declaration", "declarationAccuracy"],
  ["Identity processing consent", "identityProcessingConsent"], ["Signature consent", "signatureConsent"],
] as const;

function formatTime(date: Date) {
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(date) + " UTC";
}

function Decisions({ decisions }: { decisions: Stage["approvals"] }) {
  return decisions.map(decision => <div key={decision.id} className="mt-3 space-y-1 rounded-lg bg-slate-50 p-3">
    <p><strong>{decision.action}</strong> · {decision.adminEmail} · {formatTime(decision.createdAt)}</p>
    {decision.action === "Correction Requested" && decision.candidateFacingNote &&
      <p className="whitespace-pre-wrap"><strong>Reason for correction</strong><br />{decision.candidateFacingNote}</p>}
  </div>);
}

/** Render only inside the authorized, sensitive-data review. This component
 * deliberately has no decision, inspection or verification controls. */
export function Stage2SubmissionHistory({ stage }: { stage: Stage }) {
  if (!stage.submissions.length && !stage.approvals.length) return null;
  const decisions = [...stage.approvals].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
  const unlinked = decisions.filter(item => !item.reviewedSubmissionId);
  return <section aria-labelledby="stage2-history" className="mt-6 space-y-3 border-t border-slate-200 pt-5 text-sm [overflow-wrap:anywhere]">
    <h3 id="stage2-history" className="text-base font-bold">Stage 2 submission history</h3>
    <p className="text-slate-600">Read-only copies. Review decisions apply to the latest submission above.</p>
    {stage.submissions.map((submission, index) => {
      const reviews = decisions.filter(item => item.reviewedSubmissionId === submission.id);
      const status = reviews[0]?.action ?? (index === 0 && ["Submitted", "Under Review"].includes(stage.status)
        ? stage.status : "No linked decision");
      const data = submission.payload;
      const values = data && typeof data === "object" && !Array.isArray(data) ? data : {};
      const signature = submission.signature;
      return <details key={submission.id} className="rounded-xl border border-slate-200 p-4">
        <summary className="cursor-pointer font-semibold">
          Version {submission.version} · {submission.version === 1 ? "Original submission" : "Corrected submission"}
          {index === 0 && " (latest)"} · {status}
          <span className="ml-2 inline-block text-teal-800 underline">View submission</span>
        </summary>
        <p className="mt-3">Submitted {formatTime(submission.submittedAt ?? submission.createdAt)}</p>
        <Decisions decisions={reviews} />
        <dl className="mt-4 grid gap-x-6 gap-y-3 sm:grid-cols-2">
          {details.map(([label, key]) => {
            const value = values[key];
            if (typeof value !== "boolean" && (typeof value !== "string" || !value)) return null;
            return <div key={key}>
              <dt className="font-semibold text-slate-600">{label}</dt>
              <dd className="whitespace-pre-wrap">{typeof value === "boolean" ? value ? "Yes" : "No" : value}</dd>
            </div>;
          })}
        </dl>
        <p className="mt-4"><strong>Electronic signature</strong> · {signature
          ? `${signature.typedName} · ${signature.confirmed ? "Confirmed" : "Unconfirmed"} · ${formatTime(signature.signedAt)}`
          : "No signature on file"}</p>
        {submission.documents.map(({ id, uploadedDocument: file }) => file && file.applicationId === stage.applicationId &&
          <div key={id} className="mt-3 flex min-w-0 flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3">
            <p><strong>{file.kind}</strong><br />{file.fileName}</p>
            {file.restricted && file.scanStatus === "CLEAN" && file.releasedAt
              ? <AdminDocumentActions url={`/api/admin/applications/${stage.applicationId}/uploads/${file.id}`}
                  filename={file.fileName} previewable={["application/pdf", "image/jpeg", "image/png", "image/webp"].includes(file.mimeType)} />
              : <span className="font-semibold text-amber-800">Document unavailable for viewing</span>}
          </div>)}
      </details>;
    })}
    {unlinked.length > 0 && <details className="rounded-xl border border-slate-200 p-4">
      <summary className="cursor-pointer font-semibold">Earlier decisions without a recorded submission version</summary>
      <Decisions decisions={unlinked} />
    </details>}
  </section>;
}
