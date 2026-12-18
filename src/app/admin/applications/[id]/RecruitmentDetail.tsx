// Shared renderer for the authorized HRMS workspace.
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Prisma } from "@prisma/client";

import type { ReactNode } from "react";
import { stages as stageDefinitions } from "@/lib/hiring";
import { stageReviewAvailability, isCurrentRecruitmentStage } from "@/lib/hr/recruitment/stage-review";
import { screeningProgress } from "@/lib/hr/recruitment/screening-progress";
import { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";
import { loadRecruitmentTools } from "@/app/hr/admin/applications/[id]/RecruitmentTools";
import { StatusBadge } from "@/components/StatusBadge";
import { prisma } from "@/lib/prisma";
import { offerHistoryDisplay } from "@/lib/hr/recruitment/offer-history-display";
import { stageOneCorrectionFields, stageOneCorrectionLabels } from "@/lib/hr/recruitment/candidate-corrections";
import { assessmentResponse } from "@/lib/hr/recruitment/candidate-assessments";
import { requireRecruitmentRead, canReadRecruitmentSensitive, canManageRecruitmentStage } from "@/lib/hr/recruitment/stage-access";
import { evaluateFinalHiringReadiness } from "@/lib/hr/recruitment/final-hiring";
import { currentStage2IdentityVerification } from "@/lib/hr/recruitment/stage2-identity";
import { assertRecruitmentStageAccess } from "@/lib/hr/recruitment/stage-access";
import { StageAuthorityError } from "@/lib/hr/recruitment/stage-authority-error";
import { stage2IdentityInspectionReadiness } from "@/lib/hr/recruitment/stage2-identity";
import { documentInspectionIssueMessage, type DocumentInspectionIssue } from "@/lib/hr/recruitment/document-inspection-readiness";
import {
  privateUploadConfigurationStatus,
  privateUploadDiagnostic,
} from "@/lib/storage";
import {
  parseStage3Metadata,
  isStage3InstructionResponse,
  parseStage5RoleSchedule,
} from "@/lib/hiring";
import {
  adminStage1Action,
  permanentlyDeleteApplicationAction,
  restoreApplicationAction,
  softDeleteApplicationAction,
  adminStage2Action,
  adminStage2IdentityVerificationAction,
  adminStage3Action,
  adminOfferAction,
  adminStage5AgreementAction,
  adminStage5Action,
  adminStage6Action,
  adminStage7Action,
  adminStage8Action,
} from "../actions";
import { Stage3DraftSummary, Stage3InstructionForm } from "./Stage3InstructionForm";
import { stage3DraftSummary } from "@/lib/hr/recruitment/stage3-instructions";
import { loadStageNoticeHistory } from "@/lib/hr/notifications/recruitment-stage-notice";
import { Stage2SubmissionHistory } from "./Stage2SubmissionHistory";
import { AdminDocumentActions } from "./AdminDocumentActions";
import { Stage8RejectConfirmation } from "./Stage8RejectConfirmation";
import { Stage8ReopenConfirmation } from "./Stage8ReopenConfirmation";
import { Stage5DraftForm } from "./Stage5DraftForm";
import { StageReviewForm } from "./StageReviewForm";
import { Stage8ChecklistControls } from "./Stage8ChecklistControls";

type AdminApplication = Prisma.JobApplicationGetPayload<{
  include: {
    applicant: true;
    stages: {
      include: {
        submissions: {
          include: {
            signature: true;
            documents: {
              include: {
                uploadedDocument: true;
              };
            };
          };
        };
        approvals: true;
      };
    };
    emails: true;
    auditLogs: true;
    offer: true;
    employmentAgreement: true;
  };
}>;

type ApplicationStage = AdminApplication["stages"][number];
type ApplicantDocument = NonNullable<
  ApplicationStage["submissions"][number]
>["documents"][number];
type EmailNotification = AdminApplication["emails"][number];
type AuditLog = AdminApplication["auditLogs"][number];

type UploadDiagnostic = Awaited<ReturnType<typeof privateUploadDiagnostic>> & {
  databaseMetadataSizeBytes: number | null;
};

function yesNo(value: boolean) {
  return value ? "Yes" : "No";
}

function finalStageEvidenceStatus(stage: ApplicationStage | undefined, order: number) {
  if (!stage) return "Missing · create or restore the required stage record";
  if (stage.status !== "Approved" && stage.status !== "Completed") return `${stage.status} · complete and approve this stage`;
  if (order === 4) return `${stage.status} · offer acceptance is checked separately`;
  const currentSubmission = stage.submissions[0];
  if (!currentSubmission) return `${stage.status} · no submission exists on this legacy stage`;
  const latestApproval = [...stage.approvals].sort((left, right) =>
    right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id),
  )[0];
  const currentApproval = latestApproval?.action === "Approved" && latestApproval.reviewedSubmissionId === currentSubmission.id;
  return currentApproval ? `${stage.status} · current submission approved` : "STALE · current submission has no matching approval; review the latest submission";
}

function StorageDiagnosticsPanel({
  status,
  diagnostics,
}: {
  status: Awaited<ReturnType<typeof privateUploadConfigurationStatus>>;
  diagnostics: Array<{
    id: string;
    label: string;
    diagnostic: UploadDiagnostic;
  }>;
}) {
  return (
    <details className="mt-4 rounded-2xl border border-blue-200 bg-blue-50 p-4 text-sm text-slate-800">
      <summary className="cursor-pointer font-bold text-blue-950">
        Storage diagnostics
      </summary>
      <p className="mt-1 text-xs text-blue-900">
        Admin storage diagnostics: admin-only runtime view of the upload
        provider, configured root, resolved paths, and on-disk file checks.
      </p>
      <dl className="mt-3 grid gap-2 md:grid-cols-2">
        <div>
          <dt className="font-semibold">Selected provider</dt>
          <dd>{status.provider}</dd>
        </div>
        <div>
          <dt className="font-semibold">APP_ENV</dt>
          <dd>{status.appEnv ?? "Not set"}</dd>
        </div>
        <div>
          <dt className="font-semibold">NODE_ENV</dt>
          <dd>{status.nodeEnv ?? "Not set"}</dd>
        </div>
        <div>
          <dt className="font-semibold">PRIVATE_UPLOAD_ROOT configured</dt>
          <dd>{yesNo(status.rootConfigured)}</dd>
        </div>
        <div className="md:col-span-2">
          <dt className="font-semibold">Resolved upload root</dt>
          <dd className="break-all font-mono text-xs">
            {status.resolvedPrivateUploadRoot}
          </dd>
        </div>
        <div>
          <dt className="font-semibold">Root directory exists</dt>
          <dd>{yesNo(status.rootExists)}</dd>
        </div>
        <div>
          <dt className="font-semibold">Root directory writable</dt>
          <dd>{yesNo(status.rootWritable)}</dd>
        </div>
      </dl>
      {diagnostics.length ? (
        <div className="mt-4 grid gap-3">
          {diagnostics.map(({ id, label, diagnostic }) => (
            <details
              className="rounded-xl border border-blue-100 bg-white p-3"
              key={id}
            >
              <summary className="cursor-pointer font-semibold text-blue-950">
                {label}
              </summary>
              <dl className="mt-3 grid gap-2 md:grid-cols-2">
                <div>
                  <dt className="font-semibold">Provider</dt>
                  <dd>{diagnostic.provider}</dd>
                </div>
                <div>
                  <dt className="font-semibold">Storage key present</dt>
                  <dd>{yesNo(diagnostic.storageKeyPresent)}</dd>
                </div>
                <div>
                  <dt className="font-semibold">
                    PRIVATE_UPLOAD_ROOT configured
                  </dt>
                  <dd>{yesNo(diagnostic.privateUploadRootConfigured)}</dd>
                </div>
                <div>
                  <dt className="font-semibold">File exists</dt>
                  <dd>{yesNo(diagnostic.fileExists)}</dd>
                </div>
                <div>
                  <dt className="font-semibold">Root exists</dt>
                  <dd>{yesNo(diagnostic.rootExists)}</dd>
                </div>
                <div>
                  <dt className="font-semibold">Root writable</dt>
                  <dd>{yesNo(diagnostic.rootWritable)}</dd>
                </div>
                <div>
                  <dt className="font-semibold">File size on disk</dt>
                  <dd>{diagnostic.fileSizeOnDisk ?? "Missing"}</dd>
                </div>
                <div>
                  <dt className="font-semibold">Metadata size from database</dt>
                  <dd>{diagnostic.databaseMetadataSizeBytes ?? "Missing"}</dd>
                </div>
                <div className="md:col-span-2">
                  <dt className="font-semibold">
                    Resolved private upload root
                  </dt>
                  <dd className="break-all font-mono text-xs">
                    {diagnostic.resolvedPrivateUploadRoot}
                  </dd>
                </div>
                <div className="md:col-span-2">
                  <dt className="font-semibold">Expected resolved file path</dt>
                  <dd className="break-all font-mono text-xs">
                    {diagnostic.expectedResolvedFilePath ?? "Unavailable"}
                  </dd>
                </div>
              </dl>
            </details>
          ))}
        </div>
      ) : (
        <p className="mt-3 text-sm text-blue-900">
          No uploaded document records are attached to this application.
        </p>
      )}
    </details>
  );
}

type PageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
};

function formatDateTime(value?: Date | null) {
  return value ? value.toISOString() : "Missing";
}

function formatField(value: unknown) {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (value === null || value === undefined || value === "") return "Not available";
  return String(value);
}

function InfoGrid({ rows }: { rows: Array<[string, unknown]> }) {
  return (
    <dl className="grid min-w-0 gap-3 text-sm md:grid-cols-2">
      {rows.map(([label, value]) => (
        <div
          className="min-w-0 rounded-2xl border border-slate-200 bg-slate-50 p-4"
          key={label}
        >
          <dt className="font-semibold text-slate-500">{label}</dt>
          <dd className="mt-1 min-w-0 whitespace-pre-wrap break-words text-slate-950 [overflow-wrap:anywhere]">
            {formatField(value)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ReviewStage({ order, current, status, children }: {
  order: number; current: boolean; status?: string; children: ReactNode;
}) {
  const title = stageDefinitions.find(stage => stage.order === order)?.title;
  return <details open={current} className={`card mt-4 p-5 ${current ? "border-teal-400" : ""}`}>
    <summary className="cursor-pointer rounded-sm font-bold text-slate-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700">
      <span>Stage {order} · {title}</span>{" "}
      <StatusBadge status={status ?? "Locked"} />
    </summary>
    <div id={`stage-${order}`} tabIndex={-1} className="mt-5 scroll-mt-24">{children}</div>
  </details>;
}

async function StageActionForm({
  action,
  applicationId,
  stage,
  expectedSubmissionId,
  correctionAvailable = true,
  availability,
}: {
  action: (formData: FormData) => void | Promise<void>;
  applicationId: string;
  stage: string;
  expectedSubmissionId: string;
  correctionAvailable?: boolean;
  availability: ReturnType<typeof stageReviewAvailability>;
}) {
  if (availability === "read-only") return null;
  if (availability === "waiting-for-submission") return <p className="mt-3 text-sm text-slate-700">Waiting for the candidate’s current submission.</p>;
  if (!(await canManageRecruitmentStage(applicationId, Number(stage.replace('Stage ', ''))))) return <p className="mt-3 text-sm">This stage is read-only for your role or assignment.</p>;
  return (
    <StageReviewForm review={stage} action={action} className="mt-4 flex flex-wrap gap-2">
      <input type="hidden" name="applicationDbId" value={applicationId} />
      <input type="hidden" name="expectedSubmissionId" value={expectedSubmissionId} />
      <label className="block w-full text-sm font-semibold">Private notes (optional)
        <textarea className="input mt-1" name="notes" maxLength={500} />
      </label>
      {['Stage 1', 'Stage 2', 'Stage 5'].includes(stage) && <label className="block w-full text-sm font-semibold">
        {stage === 'Stage 2' ? 'Reason for correction (visible to the candidate)' : 'Candidate instructions for a correction'}
        {stage === 'Stage 2' && <span className="mt-1 block text-sm font-normal text-slate-600">Required only when requesting a correction. Describe what to change in 10–1,000 characters. Keep private notes and ID numbers out of this message.</span>}
        <textarea className="input mt-1" name="candidateInstructions" maxLength={stage === 'Stage 2' ? 1000 : 500} />
      </label>}
      {stage === 'Stage 1' && <fieldset className="w-full space-y-1">
        <legend className="text-sm font-semibold">Fields to correct</legend>
        {stageOneCorrectionFields.map(field => <label className="mr-4 inline-flex gap-2 text-sm" key={field}>
          <input name="correctionFields" type="checkbox" value={field} /> {stageOneCorrectionLabels[field]}
        </label>)}
      </fieldset>}
      {availability === "draft-pending" ? <p className="w-full text-sm text-slate-700">Release the saved Stage 3 draft before approval.</p> :
        availability === "screening-outstanding" ? <p className="w-full text-sm text-slate-700">Complete outstanding screening, replace cancelled activities, or obtain an approved waiver before approval.</p> :
        <button className="btn btn-primary" name="action" value="approve">Approve {stage}</button>}
      {correctionAvailable && <button className="btn btn-secondary" name="action" value="correction">
        Request correction
      </button>}
      <button
        className="btn btn-secondary border-red-300 text-red-800"
        name="action"
        value="reject"
      >
        Reject {stage}
      </button>
    </StageReviewForm>
  );
}


async function Stage8FinalApprovalForm({ applicationId, expectedSubmissionId }: { applicationId: string; expectedSubmissionId: string }) {
  const user = await requireRecruitmentRead(applicationId);
  const scope = { applicationId, organizationId: user.organizationId };
  const [handover, finalStage] = await Promise.all([
    prisma.hrRecruitmentHandover.findFirst({ where: scope, select: { id: true } }),
    prisma.hiringStage.findFirst({ where: { applicationId, stageOrder: 8 }, select: { status: true } }),
  ]);
  if (!finalStage || !["Available", "Correction Requested"].includes(finalStage.status)) {
    return <p className="mt-3 text-sm">No final review decision is currently available.</p>;
  }
  const readiness = await prisma.$transaction(tx => evaluateFinalHiringReadiness(tx, scope, { ...scope, actorUserId: user.id }));
  if (readiness.status === "UNAUTHORIZED") return <p className="mt-3 text-sm">Unauthorized: only the designated primary administrator with MFA can make the final hiring decision.</p>;
  if (readiness.status === "SYSTEM_FAILURE") return <section className="mt-4 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm" role="alert"><h3 className="font-semibold text-red-950">Final hiring readiness could not be evaluated</h3><p className="mt-1">{readiness.message} Reload later or ask an administrator to check service health.</p><ul className="mt-3 space-y-2">{readiness.requirements.map(item => <li key={item.key}><strong>{item.name}:</strong> {item.status === "NOT_EVALUATED" ? "Not evaluated" : item.status}. {item.reason}{item.resolutionPath && <> <a className="underline" href={item.resolutionPath}>Open {item.workflow}</a></>}</li>)}</ul></section>;
  const snapshot = readiness.status === "READY" ? readiness.snapshot : null;
  return <>
  <StageReviewForm review="Stage 8" action={adminStage8Action} className="mt-4 space-y-5 rounded-2xl border border-blue-200 bg-blue-50 p-4">
    <input type="hidden" name="expectedSubmissionId" value={expectedSubmissionId} />
    <input type="hidden" name="applicationDbId" value={applicationId} />
    <input type="hidden" name="expectedHiringEvidenceDigest" value={snapshot?.evidenceDigest ?? ""} />
    {handover && <p className="text-sm"><a className="underline" href={`/hr/admin/handovers/${handover.id}`}>Review linked eligibility requirements and inspections</a></p>}
    <section className="rounded-lg border border-blue-200 bg-white p-3 text-sm" aria-labelledby="final-hiring-readiness-title" data-readiness-code={readiness.code}>
      <h3 id="final-hiring-readiness-title" className="font-semibold text-blue-950">Authoritative final hiring readiness · {readiness.status === "READY" ? "Ready" : "Blocked"}</h3>
      <p className="mt-1 text-slate-800" role={readiness.status === "READY" ? "status" : "alert"}>{readiness.message}</p>
      <ul className="mt-3 space-y-2">
        {readiness.requirements.map(item => <li key={item.key} className="rounded border border-slate-200 p-2">
          <p><strong>{item.name}:</strong> {item.status === "SATISFIED" ? "Satisfied" : item.status === "NOT_EVALUATED" ? "Not evaluated" : "Outstanding"}</p>
          <p>{item.reason}</p>
          {item.dependsOn?.length ? <p className="text-slate-600">Depends on: {item.dependsOn.map(key => readiness.requirements.find(requirement => requirement.key === key)?.name ?? key).join(", ")}.</p> : null}
          {item.resolutionPath ? <p><a className="underline" href={item.resolutionPath}>Open {item.workflow} resolution</a></p> : <p className="text-slate-600">Resolution: {item.workflow} authority is required; contact the organization’s primary administrator.</p>}
        </li>)}
      </ul>
    </section>
    <label className="block text-sm font-semibold">Optional final HR notes (admin-only)<textarea className="input mt-1 min-h-24" name="finalHrNotes" maxLength={1500} /></label>
    <label className="block text-sm font-semibold">Optional candidate-facing note<textarea className="input mt-1 min-h-20" name="candidateFacingNote" maxLength={1000} /></label>
    <Stage8RejectConfirmation />
    <div className="flex flex-wrap gap-2"><Stage8ChecklistControls ready={Boolean(snapshot)} readinessMessage={readiness.status === "READY" ? undefined : readiness.message} /><button className="btn btn-secondary" name="action" value="correction">Request Stage 8 correction</button></div>
  </StageReviewForm>
  </>;
}

function actionBanner(params: Record<string, string | undefined>) {
  const messages: string[] = [];
  if (params.success === "approved")
    messages.push("Stage 1 was approved. Stage 2 is available and the candidate notification was queued.");
  if (params.success === "decision_already_recorded")
    messages.push("This decision is already recorded. No additional notification was sent.");
  if (params.success === "already_approved")
    messages.push("Stage 1 is already approved.");
  if (params.success === "rejected") messages.push("Application was rejected.");
  if (params.success === "correction")
    messages.push("Correction was requested.");
  if (params.success === "soft_deleted")
    messages.push("Application moved to deleted records.");
  if (params.success === "restored") messages.push("Application restored.");
  if (params.success === "stage2_approved")
    messages.push("Stage 2 approved. The candidate will be notified when you release the Stage 3 instructions.");
  if (params.success === "stage2_already_approved")
    messages.push("Stage 2 is already approved.");
  if (params.success === "stage2_correction")
    messages.push(params.warning === "email_failed" ? "Stage 2 correction was requested." : "Stage 2 correction was requested and the candidate notification was queued.");
  if (params.error === "stage2_correction_validation")
    messages.push("Enter a candidate-facing reason for correction between 10 and 1,000 characters.");
  if (params.success === "stage2_rejected")
    messages.push("Stage 2 was rejected.");
  if (params.success === "stage2_identity_verified")
    messages.push("The current Stage 2 identity document was formally verified. Its evidence is available to the HR handover without repeating the review.");
  if (params.success === "stage2_identity_not_verified")
    messages.push("The Stage 2 identity document was recorded as not verified. Stage 2 progression and final hiring remain blocked until current identity evidence is verified.");
  if (params.success === "stage3_released")
    messages.push("Stage 3 instructions were released/updated.");
  if (params.success === "stage3_approved")
    messages.push("Stage 3 was approved and Stage 4 is now available.");
  if (params.success === "stage3_already_approved")
    messages.push("Stage 3 is already approved.");
  if (params.success === "stage3_correction")
    messages.push("Stage 3 correction was requested.");
  if (params.success === "stage3_rejected")
    messages.push("Stage 3 was rejected.");
  if (params.success === "offer_draft") messages.push("Draft offer saved.");
  if (params.success === "offer_released")
    messages.push("Offer released to candidate.");
  if (params.success === "offer_withdrawn") messages.push("Offer withdrawn.");
  if (params.success === "stage8_finalized") messages.push("Stage 8 finalized and hiring workflow marked hired.");
  if (params.success === "stage8_correction") messages.push("Stage 8 correction requested without rolling back prior stages.");
  if (params.success === "stage8_rejected") messages.push("Stage 8 rejected and application marked rejected.");
  if (params.success === "stage5_approved") messages.push("The agreement was approved. Stage 6 is available to the candidate and HR handover is ready.");
  if (params.success === "stage5_draft") messages.push("Agreement draft saved.");
  if (params.success === "stage5_released") messages.push("Agreement released to the candidate for signature.");
  if (params.success === "stage8_reopened") messages.push("The application was returned to Stage 8 final review. Prior evidence remains in the history and the candidate notice was queued.");
  if (params.success === "stage5_correction") messages.push("Agreement correction requested.");
  if (params.success === "stage5_rejected") messages.push("Agreement rejected.");
  if (params.success === "stage6_approved") messages.push("Stage 6 approved. Stage 7 is available to the candidate.");
  if (params.success === "stage7_approved") messages.push("Stage 7 approved. Final HR review is available.");
  if (["stage6_correction", "stage7_correction"].includes(params.success ?? "")) messages.push("Correction requested. The application remains at this stage.");
  if (["stage6_rejected", "stage7_rejected"].includes(params.success ?? "")) messages.push("Rejection recorded.");
  if (params.error === "screening_outstanding") messages.push("Complete, replace, or obtain an approved waiver for outstanding screening activities before approval.");
  if (params.error === "review_not_ready") messages.push("This stage is no longer ready for review. Check the current stage and the latest candidate submission.");
  if (params.error === "stage2_identity_required") messages.push("Stage 2 cannot be approved until an authorized reviewer inspects and verifies a current Stage 2 identity document.");
  if (params.error === "stage6_verification_required") messages.push("Stage 6 approval is blocked until current Stage 2 identity and separate employment eligibility evidence are verified. Open the linked HR handover and Stage 2 review below.");
  if (params.error === "stage7_verification_required") messages.push("Stage 7 approval is blocked because a required identity or employment eligibility verification is missing, expired, superseded, or unavailable. Resolve it in the linked HR handover and Stage 2 review below.");
  if (params.error === "stage2_identity_review_blocked") messages.push("The identity review could not be saved. Confirm your assigned review access, inspect the exact current document, and provide a verification reason.");
  if (params.error?.startsWith("stage2_inspection_")) {
    const issue = params.error.slice("stage2_inspection_".length).toUpperCase() as DocumentInspectionIssue;
    messages.push(documentInspectionIssueMessage(issue));
  }
  if (params.error === "identity_verification_failed") messages.push("The identity review could not be saved because the service encountered an unexpected error. No final hiring decision was made.");
  if (params.error === "stage1_correction_validation") messages.push("Select at least one field and enter instructions for the candidate.");
  if (params.error === "stage5_validation") messages.push("Complete the required agreement and role schedule fields.");
  if (params.error === "stage5_stale") messages.push("Stage 5 is no longer open for draft editing or release. Reload the application.");
  if (params.error === "stage8_reopen_reason") messages.push("Enter a reopening reason of at least 10 characters.");
  if (params.error === "stage8_reopen_blocked") messages.push("This application cannot be reopened in its current state. Check its vacancy, conversion, and candidate application status.");
  if (params.error === "stage8_reopen_failed") messages.push("The application changed during reopening. Reload and review the current state.");
  if (params.error === "stage5_offer_required") messages.push("The candidate must accept the current governed offer before the agreement can be prepared.");
  if (params.error === "stage6_missing_submission" || params.error === "stage7_missing_submission") messages.push("A signed candidate submission is required for approval.");
  if (params.error === "stage6_validation" || params.error === "stage7_validation") messages.push("Review the selected decision and the private notes before submitting.");
  if (params.error === "stage8_validation") messages.push("Complete all required final HR checklist items before finalizing Stage 8.");
  if (params.error === "stage8_final_review_blocked") messages.push("Final review is blocked. Confirm the accepted offer, eligibility evidence and primary administrator authority.");
  if (params.error === "stage8_prior_stages_incomplete") messages.push("Stage 8 cannot be finalized until Stages 1–7 are approved/completed and the offer is accepted.");
  if (params.error === "stage8_reopen_not_supported") messages.push("Rejected Stage 8 records cannot be finalized without a supported reopening workflow.");
  if (params.warning === "email_failed")
    messages.push(
      "The decision was saved. Email delivery could not be confirmed. Check notification history before contacting the candidate.",
    );
  if (params.error === "governed_offer_required") messages.push("Use the versioned offer workspace to create or issue offers.");
  if (params.error === "action_failed")
    messages.push(
      "The admin action could not be completed. Please refresh and try again.",
    );
  if (params.error === "stage_authority_changed")
    messages.push("You no longer have authority to review this stage. Your hiring-team membership, assigned HR person or role may have changed. No decision was saved. Refresh this page to see current access.");
  if (params.error === "stage_submission_changed")
    messages.push("The applicant submission changed. No decision was saved. Reload and review the current response before submitting again.");
  if (params.error === "missing_stage")
    messages.push(
      "Required hiring stage data is missing. Please contact an administrator.",
    );
  if (params.error === "invalid_action") messages.push("Invalid admin action.");
  if (params.error === "invalid_confirmation")
    messages.push("Confirmation did not match. No records were deleted.");
  if (params.error === "restore_before_stage_action")
    messages.push("Restore this application before taking stage actions.");
  if (params.error === "delete_failed")
    messages.push("Delete failed. Please refresh and try again.");
  if (params.error === "file_delete_failed")
    messages.push(
      "Private file deletion failed, so the application was not permanently deleted.",
    );
  return messages;
}

export default async function AdminApplicationDetail({
  params,
  searchParams,
}: PageProps) {
  const [resolvedParams, resolvedSearchParams] = await Promise.all([params, searchParams]);
  const auth = await requireAuthenticatedUser();
  const adminSession = auth.user;

  const application = await prisma.jobApplication.findUnique({
    where: { id: resolvedParams.id },
    include: {
      applicant: true,
      stages: {
        orderBy: { stageOrder: "asc" },
        include: {
          submissions: {
            orderBy: { version: "desc" },
            include: {
              signature: true,
              documents: {
                include: {
                  uploadedDocument: true,
                },
              },
            },
          },
          approvals: true,
        },
      },
      emails: true,
      auditLogs: true,
      offer: true,
      employmentAgreement: { include: { activeRevision: true } },
    },
  });

  if (!application) {
    notFound();
  }
  const sensitiveVisible = await canReadRecruitmentSensitive(application.id);
  const stageNotices = application.organizationId === adminSession.organizationId
    ? await loadStageNoticeHistory(prisma, { organizationId: adminSession.organizationId, applicationId: application.id })
    : [];
  if (!sensitiveVisible) {
    for (const stage of application.stages) {
      if (stage.stageOrder >= 6) { stage.submissions = []; stage.approvals = []; }
    }
  }

  const stageOne = application.stages.find(
    (stage: ApplicationStage) => stage.stageOrder === 1,
  );
  const stageOneSubmission = stageOne?.submissions[0];
  const stageOneStatus = stageOne?.status ?? application.status;
  const currentApplicationStatus = application.recruitmentStatus === 'WITHDRAWN' ? 'Withdrawn' : application.status;
  const stageTwo = application.stages.find(
    (stage: ApplicationStage) => stage.stageOrder === 2,
  );
  const stageTwoSubmission = stageTwo?.submissions[0];
  const stageTwoPayload = (stageTwoSubmission?.payload ?? {}) as Record<
    string,
    string | boolean
  >;
  const stageTwoSignature = stageTwoSubmission?.signature;
  const stageTwoDocuments = stageTwoSubmission?.documents ?? [];
  const stageThree = application.stages.find(
    (stage: ApplicationStage) => stage.stageOrder === 3,
  );
  const stageThreeMetadata = parseStage3Metadata(stageThree?.metadata);
  const latestStageThreeSubmission = stageThree?.submissions[0];
  const instructionResponse = stageThree?.submissions.find(submission => isStage3InstructionResponse(submission.payload));
  const stageThreeSubmission = instructionResponse ?? latestStageThreeSubmission;
  const stageThreePayload = (stageThreeSubmission?.payload ?? {}) as Record<
    string,
    string | boolean
  >;
  const stageThreeDocuments = stageThreeSubmission?.documents ?? [];
  const signature = stageOneSubmission?.signature;
  const documents = stageOneSubmission?.documents ?? [];
  const documentsWithAvailability = await Promise.all(
    documents.map(async (document: ApplicantDocument) => {
      const diagnostic = document.uploadedDocument
        ? await privateUploadDiagnostic(
            document.uploadedDocument.storageKey,
            document.uploadedDocument.provider,
          )
        : null;
      return {
        document,
        privateFileAvailable: Boolean(diagnostic?.fileExists),
        diagnostic,
      };
    }),
  );
  const stageTwoDocumentsWithAvailability = await Promise.all(
    stageTwoDocuments.map(async (document: ApplicantDocument) => {
      const diagnostic = document.uploadedDocument
        ? await privateUploadDiagnostic(
            document.uploadedDocument.storageKey,
            document.uploadedDocument.provider,
          )
        : null;
      return {
        document,
        privateFileAvailable: Boolean(diagnostic?.fileExists),
        diagnostic,
      };
    }),
  );
  let identityReview: Awaited<ReturnType<typeof currentStage2IdentityVerification>> | null = null;
  let identityReviewSystemFailure = false;
  if (sensitiveVisible && adminSession.organizationId) {
    try {
      identityReview = await prisma.$transaction(tx => currentStage2IdentityVerification(tx,
        { organizationId: adminSession.organizationId!, applicationId: application.id }, { checkAvailability: true }));
    } catch {
      identityReviewSystemFailure = true;
    }
  }
  let canReviewStage2Identity = false;
  if (sensitiveVisible && auth.permissions.has("document.verify") && adminSession.organizationId &&
      application.currentStageOrder >= 2 && application.currentStageOrder <= 8 &&
      !["Hired", "Rejected", "Withdrawn"].includes(application.status)) {
    try {
      await prisma.$transaction(tx => assertRecruitmentStageAccess(tx, {
        organizationId: adminSession.organizationId!, applicationId: application.id,
        actorUserId: adminSession.id, stage: application.currentStageOrder === 2 ? 2 : 6,
      }));
      canReviewStage2Identity = true;
    } catch (error) {
      if (!(error instanceof StageAuthorityError)) throw error;
    }
  }
  const stage2InspectionReadiness = await Promise.all(stageTwoDocuments.filter((item: ApplicantDocument) => item.uploadedDocument && ["Stage 2 Primary ID Document", "Stage 2 Secondary ID Document"].includes(item.uploadedDocument.kind)).map(async (item: ApplicantDocument) => {
    if (!stageTwoSubmission || !adminSession.organizationId) return [item.uploadedDocument!.id, { status: "CURRENT_SUBMISSION_REQUIRED" as const, message: "A current Stage 2 submission is required." }] as const;
    const result = await prisma.$transaction((tx) => stage2IdentityInspectionReadiness(tx, {
      organizationId: adminSession.organizationId!, applicationId: application.id, actorUserId: adminSession.id,
      uploadedDocumentId: item.uploadedDocument!.id, expectedSubmissionId: stageTwoSubmission.id,
    }, { checkAvailability: true }));
    return [item.uploadedDocument!.id, result] as const;
  }));
  const stage2InspectionByDocument = new Map(stage2InspectionReadiness);
  const stageFour = application.stages.find(
    (stage: ApplicationStage) => stage.stageOrder === 4,
  );
  const stageFive = application.stages.find(
    (stage: ApplicationStage) => stage.stageOrder === 5,
  );
  const stageSix = application.stages.find(
    (stage: ApplicationStage) => stage.stageOrder === 6,
  );
  const stageSeven = application.stages.find(
    (stage: ApplicationStage) => stage.stageOrder === 7,
  );
  const stageEight = application.stages.find(
    (stage: ApplicationStage) => stage.stageOrder === 8,
  );
  const offer = application.offer;
  const agreement = application.employmentAgreement;
  const roleSchedule = parseStage5RoleSchedule(agreement?.roleSchedule);
  const stageFiveSubmission = stageFive?.submissions[0];
  const stageFiveSignature = stageFiveSubmission?.signature;
  const stageSixSubmission = stageSix?.submissions[0];
  const stageSixPayload = (stageSixSubmission?.payload ?? {}) as Record<string, string | boolean | Record<string, boolean>>;
  const stageSixSignature = stageSixSubmission?.signature;
  const stageSixDocuments = stageSixSubmission?.documents ?? [];
  const stageSevenSubmission = stageSeven?.submissions[0];
  const stageSevenPayload = (stageSevenSubmission?.payload ?? {}) as Record<string, unknown>;
  const stageSevenSections = (stageSevenPayload.sections ?? {}) as Record<string, boolean>;
  const stageSevenSignature = stageSevenSubmission?.signature;
  const stageEightSubmission = stageEight?.submissions[0];
  const stageEightPayload = (stageEightSubmission?.payload ?? {}) as Record<string, unknown>;
  const [canManageScreening, canManageOffer, canManageAgreement, governedOffer, screening, handover] = await Promise.all([
    canManageRecruitmentStage(application.id, 3), canManageRecruitmentStage(application.id, 4), canManageRecruitmentStage(application.id, 5),
    prisma.hrRecruitmentOffer.findFirst({ where: { applicationId: application.id, organizationId: adminSession.organizationId }, select: {
      id: true, status: true, activeVersionId: true, acceptedVersionId: true,
      acceptedVersion: true,
      approvals: { select: { offerVersionId: true, decision: true, decidedAt: true } },
      deliveries: { select: { offerVersionId: true, createdAt: true } },
      acceptances: { select: { offerVersionId: true, acceptedAt: true } },
    } }),
    application.organizationId
      ? screeningProgress(prisma, { applicationId: application.id, organizationId: application.organizationId }) : null,
    application.organizationId ? prisma.hrRecruitmentHandover.findFirst({
      where: { applicationId: application.id, organizationId: application.organizationId }, select: { id: true },
    }) : null,
  ]);
  const handoverRequirements = handover ? await prisma.hrRecruitmentRequirement.findMany({
    where: { handoverId: handover.id }, select: { id: true, definitionId: true, status: true, blocking: true, expiresAt: true },
  }) : [];
  const requirementDefinitions = handoverRequirements.length && application.organizationId ? await prisma.hrRecruitmentRequirementDefinition.findMany({
    where: { organizationId: application.organizationId, id: { in: handoverRequirements.map(item => item.definitionId) } },
    select: { id: true, key: true, name: true },
  }) : [];
  const handoverRequirementStates = handoverRequirements.map(requirement => ({
    ...requirement, definition: requirementDefinitions.find(definition => definition.id === requirement.definitionId),
  }));
  const screeningOutstanding = Boolean(screening && (screening.interviewPending || screening.assessmentPending ||
    screening.interviewReplacements.length || screening.assessmentReplacements.length));
  const canReadScreeningDraft = canManageScreening || (application.organizationId === adminSession.organizationId &&
    auth.roles.some(role => role === "ADMIN" || role === "HR_ADMIN"));
  const screeningDraftRow = stageThree && isCurrentRecruitmentStage(application, 3) && canReadScreeningDraft
    ? await prisma.stage3InstructionDraft.findUnique({ where: { stageId: stageThree.id } }) : null;
  const screeningDraft = screeningDraftRow && stage3DraftSummary(screeningDraftRow);
  const availability = (stage: number, status: string | undefined, submitted: boolean) => stageReviewAvailability({
    application, stage, status, submitted, screeningOutstanding,
    screeningDraftPending: Boolean(screeningDraft && !stageThreeMetadata.releasedAt &&
      !screening?.waivers.some(waiver => waiver.status === "WAIVED")),
    screeningNeedsSubmission: stageThreeMetadata?.requiresCandidateResponse || stageThreeMetadata?.requiresUpload,
  });
  const tools = application.recruitmentStatus && application.organizationId === auth.user.organizationId
    ? await loadRecruitmentTools(application.id)
    : null;
  const setupVacancy = application.status === "Hired" && stageEight?.status === "Approved" && application.vacancyId && !application.deletedAt &&
    application.organizationId === auth.user.organizationId && auth.roles.some(role => role === "ADMIN" || role === "HR_ADMIN")
    ? await prisma.hrVacancy.findFirst({
      where: { organizationId: auth.user.organizationId, id: application.vacancyId },
      select: { responsibleHrUserId: true },
    })
    : null;
  const mayOpenEmployeeSetup = setupVacancy && (setupVacancy.responsibleHrUserId === auth.user.id ||
    (auth.user.isPrimaryAdmin && auth.roles.includes("ADMIN")));
  const currentStage = application.stages.find(stage => stage.stageOrder === application.currentStageOrder);
  const acceptedTerms = governedOffer?.acceptedVersion;
  const exactAcceptedOfferReady = Boolean(governedOffer?.status === "ACCEPTED" && acceptedTerms &&
    governedOffer.approvals.some(approval => approval.offerVersionId === acceptedTerms.id && approval.decision === "APPROVED") &&
    governedOffer.acceptances.some(acceptance => acceptance.offerVersionId === acceptedTerms.id));
  const exactSignedAgreementReady = Boolean(agreement?.status === "Approved" && stageFiveSubmission?.signature?.confirmed &&
    agreement.activeRevisionId && stageFiveSubmission.agreementRevisionId === agreement.activeRevisionId &&
    stageFive?.approvals.some(approval => approval.action === "Approved" && approval.reviewedSubmissionId === stageFiveSubmission.id));
  const stage5DraftValues: Record<string, string> = {
    title: agreement?.title ?? "Employment Agreement + Role Schedule",
    agreementText: agreement?.agreementText ?? "",
    roleOffered: acceptedTerms?.positionTitle ?? application.roleAppliedFor,
    departmentTeam: acceptedTerms?.departmentNameSnapshot ? `${acceptedTerms.departmentNameSnapshot} · ${acceptedTerms.jobPositionNameSnapshot ?? acceptedTerms.positionTitle}` : roleSchedule.departmentTeam ?? "",
    reportingManager: roleSchedule.reportingManager ?? offer?.reportingManager ?? "",
    startDate: acceptedTerms?.startLocalDate ?? acceptedTerms?.startDate?.toISOString().slice(0, 10) ?? "",
    workMode: acceptedTerms?.workMode ?? "",
    compensationSalary: acceptedTerms ? `${acceptedTerms.salary} ${acceptedTerms.currency}` : "",
    probationPeriod: roleSchedule.probationPeriod ?? offer?.probationPeriod ?? "",
    workingHours: roleSchedule.workingHours ?? "",
    dutiesAndResponsibilities: roleSchedule.dutiesAndResponsibilities ?? "",
    confidentialityAndDataProtection: roleSchedule.confidentialityAndDataProtection ?? "",
    equipmentAndSystemAccess: roleSchedule.equipmentAndSystemAccess ?? "",
    specialConditions: roleSchedule.specialConditions ?? offer?.specialConditions ?? "",
    agreementExpiryDate: roleSchedule.agreementExpiryDate ?? "",
  };
  const canEditAgreement = isCurrentRecruitmentStage(application, 5) && canManageAgreement && Boolean(acceptedTerms) &&
    Boolean(stageFive && !["Locked", "Rejected", "Approved", "Completed"].includes(stageFive.status)) &&
    (!agreement || (!agreement.candidateSubmittedAt && !["Released", "Submitted", "Correction Requested", "Approved", "Rejected"].includes(agreement.status)));
  const stage5DraftEditing = !agreement || (agreement.status === "Draft" &&
    (!agreement.draftDigest || agreement.draftVersion < 1 || resolvedSearchParams.stage5Edit === "1"));
  const currentStageTitle = stageDefinitions.find(stage => stage.order === application.currentStageOrder)?.title;
  const currentStatusLabel = application.recruitmentStatus?.toLowerCase().replaceAll("_", " ");
  const currentAssessment = stageThreePayload.kind === 'assessment-response' && typeof stageThreePayload.assessmentId === 'string'
    ? await prisma.hrAssessment.findFirst({ where: { id: stageThreePayload.assessmentId, organizationId: adminSession.organizationId,
      applicationId: application.id }, select: { id: true, status: true, assessmentType: true, evaluatorId: true } })
    : null;
  const offerHistory = offerHistoryDisplay(governedOffer, {
    approvedAt: application.stages.find(stage => stage.stageOrder === 4)?.approvals.find(approval => approval.action === 'Approved')?.createdAt,
    releasedAt: offer?.releasedAt, candidateDecisionAt: offer?.candidateDecisionAt,
  });
  const canWithdrawHistoricalOffer = isCurrentRecruitmentStage(application, 4) && canManageOffer && !governedOffer && offer?.status === "Released";
  const stageSixDocumentsWithAvailability = await Promise.all(
    stageSixDocuments.map(async (document: ApplicantDocument) => {
      const diagnostic = document.uploadedDocument
        ? await privateUploadDiagnostic(
            document.uploadedDocument.storageKey,
            document.uploadedDocument.provider,
          )
        : null;
      return { document, privateFileAvailable: Boolean(diagnostic?.fileExists), diagnostic };
    }),
  );
  const stageThreeDocumentsWithAvailability = await Promise.all(
    stageThreeDocuments.map(async (document: ApplicantDocument) => {
      const diagnostic = document.uploadedDocument
        ? await privateUploadDiagnostic(
            document.uploadedDocument.storageKey,
            document.uploadedDocument.provider,
          )
        : null;
      return {
        document,
        privateFileAvailable: Boolean(diagnostic?.fileExists),
        diagnostic,
      };
    }),
  );
  const storageStatus = await privateUploadConfigurationStatus();
  const uploadDiagnostics = [
    ...documentsWithAvailability,
    ...stageTwoDocumentsWithAvailability,
    ...stageThreeDocumentsWithAvailability,
  ]
    .filter((item) => item.document.uploadedDocument && item.diagnostic)
    .map((item) => ({
      id: item.document.uploadedDocument!.id,
      label: `${item.document.uploadedDocument!.kind}: ${item.document.uploadedDocument!.fileName}`,
      diagnostic: {
        ...item.diagnostic!,
        databaseMetadataSizeBytes: item.document.uploadedDocument!.sizeBytes,
      },
    }));
  const stageOnePdfAvailable = Boolean(
    stageOneSubmission?.submittedAt &&
    signature?.confirmed &&
    signature?.signedAt,
  );

  const stageOnePayload = (stageOneSubmission?.payload ?? {}) as Record<
    string,
    unknown
  >;
  const timelineStages = stageDefinitions.map(definition => {
    const stage = application.stages.find(row => row.stageOrder === definition.order);
    return { ...definition, stage, submission: stage?.submissions[0], approval: stage?.approvals[0] };
  });

  return (
    <div className="admin-workspace min-w-0">
      <div className="mx-auto max-w-6xl">
        <header className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
          <div>
            <Link
              className="btn btn-secondary mb-4 inline-flex"
              href={application.deletedAt ? "/hr/recruitment/archive" : "/hr/recruitment"}
            >
              ← Back to applications
            </Link>
            <p className="text-sm font-semibold uppercase tracking-wide text-slate-500">
              {application.applicationReference ?? application.applicationId}
            </p>
            <h1 className="mt-2 text-3xl font-bold text-slate-950">
              {application.applicant.fullName}
            </h1>
            <p className="mt-2 text-slate-600">
              {application.roleAppliedFor} · Stage{" "}
              {application.currentStageOrder} · {currentApplicationStatus}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <StatusBadge status={currentApplicationStatus} />
              <StatusBadge status={currentStage?.status ?? "Unavailable"} />
              {application.deletedAt ? (
                <span className="rounded-full bg-red-100 px-3 py-1 text-xs font-bold text-red-700">
                  Deleted
                </span>
              ) : null}
            </div>
          </div>
          <nav aria-label="Application workspace" className="mt-5 flex flex-wrap gap-4 border-t pt-4 text-sm font-semibold text-teal-800">
            <a className="underline" href="#current-review">Current stage</a>
            {tools && <a className="underline" href="#case-actions">Case actions</a>}
            {handover && auth.permissions.has("handover.view") && <Link className="underline" href={`/hr/admin/handovers/${handover.id}`}>HR handover</Link>}
            {application.candidateIdentityId && <Link className="underline" href={`/hr/recruitment/${application.id}/exceptions`}>Application exceptions</Link>}
            {mayOpenEmployeeSetup && <Link className="underline" href={`/hr/recruitment/${application.id}/access`}>Employee Setup</Link>}
          </nav>
        </header>

        {actionBanner(resolvedSearchParams).map((message) => (
          <p
            className="card mt-4 border border-amber-200 bg-amber-50 p-4 text-sm"
            key={message}
            role={resolvedSearchParams.error || resolvedSearchParams.warning ? "alert" : "status"}
          >
            {message}
          </p>
        ))}

        <details id="profile" className="card mt-6 p-5">
          <summary className="cursor-pointer font-bold">Profile summary</summary>
          <InfoGrid
            rows={[
              ["Name", application.applicant.fullName],
              ["Email", application.applicant.email],
              [
                "Phone",
                application.applicant.phoneE164 ??
                  application.applicant.phone ??
                  "No phone provided",
              ],
              [
                "Location",
                application.applicant.location ??
                  application.applicant.phoneCountryName ??
                  "Not captured",
              ],
              ["Role applied for", application.roleAppliedFor],
              [
                "Experience level",
                application.experienceLevel ?? "Not provided",
              ],
              ["Application date", formatDateTime(application.createdAt)],
              [
                "Current stage/status",
                `Stage ${application.currentStageOrder} · ${currentApplicationStatus}`,
              ],
            ]}
          />
        </details>

        {tools?.profile}

        <section id="current-review" className="card mt-6 scroll-mt-4 p-5">
          <h2 className="text-xl font-bold">Stage {application.currentStageOrder} · {currentStageTitle ?? "Review"}</h2>
          <p className="mt-2 text-sm text-slate-700">Recruitment status: <span className="font-semibold capitalize">{currentStatusLabel ?? currentApplicationStatus}</span></p>
          {currentStage && <a className="mt-3 inline-block font-semibold text-teal-800 underline" href={`#stage-${application.currentStageOrder}`}>Open current stage evidence and decisions</a>}
          <p className="mt-2 text-sm text-slate-600"><strong>Next action:</strong> Review the current stage evidence and any actions available to you.</p>
          {tools && <div className="mt-4">{tools.actions}</div>}
        </section>

        <section className="card mt-6 p-5">
          <h2 className="text-xl font-bold">Stage timeline / progress</h2>
          <div className="mt-4 grid gap-3 md:grid-cols-4">
            {timelineStages.map(({ order, title, stage, submission, approval }) => (
              <div
                className={`rounded-2xl border p-4 ${application.currentStageOrder === order ? "border-blue-300 bg-blue-50" : "border-slate-200 bg-slate-50"}`}
                key={order}
              >
                <p className="text-sm font-bold text-slate-950">
                  {stage && order <= application.currentStageOrder ? <a className="underline" aria-current={order === application.currentStageOrder ? "step" : undefined} href={`#stage-${order}`}>Stage {order}</a> : `Stage ${order}`}
                </p>
                <p className="mt-1 text-sm text-slate-600">
                  {stage?.title ?? title}
                </p>
                <p className="mt-3 text-sm font-semibold">
                  {stage?.status ?? "Locked"}
                </p>
                <p className="mt-2 text-xs text-slate-500">
                  {order === 4 ? 'Candidate decision' : 'Submitted'}: {formatDateTime(order === 4 ? offerHistory.candidateDecisionAt : submission?.submittedAt)}
                </p>
                <p className="text-xs text-slate-500">
                  Approved: {formatDateTime(order === 4 ? offerHistory.approvedAt : approval?.createdAt)}
                </p>
                {application.currentStageOrder === order ? (
                  <span className="mt-3 inline-flex rounded-full bg-blue-100 px-2 py-1 text-xs font-bold text-blue-700">
                    Current
                  </span>
                ) : null}
              </div>
            ))}
          </div>
        </section>

        <ReviewStage order={1} current={application.currentStageOrder === 1} status={stageOne?.status}>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h2 className="text-xl font-bold">Stage 1 Application</h2>
              <p className="text-sm text-slate-600">
                Submitted application answers, official PDF, candidate upload,
                and Stage 1 decisions.
              </p>
            </div>
            <StatusBadge status={stageOneStatus} />
          </div>
          <div className="mt-4">
            {stageOneSubmission ? (
              <InfoGrid
                rows={[
                  ["Message", stageOnePayload.message ?? application.message],
                  ["Skills", stageOnePayload.skills ?? application.skills],
                  ["Work mode preference", application.workModePreference],
                  ["Portfolio", application.portfolioUrl],
                  ["Submitted", formatDateTime(stageOneSubmission.submittedAt)],
                  [
                    "Signature",
                    signature
                      ? `${signature.typedName || "Missing typed name"} · ${signature.confirmed ? "Confirmed" : "Missing"} · ${formatDateTime(signature.signedAt)}`
                      : "Missing signature",
                  ],
                ]}
              />
            ) : (
              <p className="text-sm text-slate-600">
                No Stage 1 submission found.
              </p>
            )}
          </div>
          <h3 className="mt-5 font-semibold">Official documents</h3>
          {stageOnePdfAvailable ? (
            <div className="mt-4 w-fit">
              <AdminDocumentActions
                url={`/api/admin/applications/${application.id}/documents/stage-1`}
                filename={`${application.applicationId}-stage-1-official.pdf`}
                stageOne
              />
            </div>
          ) : (
            <p className="mt-3 text-sm text-slate-600">
              Stage 1 PDF is not available yet.
            </p>
          )}
          <h3 className="mt-5 font-semibold">Uploaded documents</h3>
          <StorageDiagnosticsPanel
            status={storageStatus}
            diagnostics={uploadDiagnostics}
          />
          {documentsWithAvailability.length > 0 ? (
            <div className="mt-4 grid gap-3">
              {documentsWithAvailability.map(
                ({ document, privateFileAvailable }) => {
                  const uploadedDocument = document.uploadedDocument;
                  const isPreviewable = uploadedDocument
                    ? [
                        "application/pdf",
                        "image/jpeg",
                        "image/png",
                        "image/webp",
                      ].includes(uploadedDocument.mimeType)
                    : false;
                  return uploadedDocument ? (
                    <article
                      className="rounded-2xl border border-slate-200 bg-slate-50 p-4"
                      key={document.id}
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0">
                          <h3 className="break-words font-semibold text-ink">
                            {uploadedDocument.fileName}
                          </h3>
                          <p className="mt-1 text-sm text-slate-600">
                            {uploadedDocument.kind} ·{" "}
                            {uploadedDocument.mimeType} ·{" "}
                            {uploadedDocument.sizeBytes} bytes
                          </p>
                          <p className="mt-1 text-xs font-semibold text-slate-500">
                            Uploaded{" "}
                            {formatDateTime(uploadedDocument.createdAt)}
                          </p>
                          {!privateFileAvailable ? (
                            <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm font-semibold text-amber-800">
                              Stored file missing from private storage. The
                              upload record exists, but the file is not
                              available on this server. Ask the candidate to
                              re-upload, or restore the file from backup.
                            </p>
                          ) : null}
                        </div>
                        <AdminDocumentActions
                          url={`/api/admin/applications/${application.id}/uploads/${uploadedDocument.id}`}
                          filename={uploadedDocument.fileName}
                          previewable={isPreviewable && privateFileAvailable}
                          available={privateFileAvailable}
                        />
                      </div>
                    </article>
                  ) : (
                    <p key={document.id}>Missing uploaded document.</p>
                  );
                },
              )}
            </div>
          ) : (
            <p className="mt-3 text-sm text-slate-600">
              No uploaded documents found.
            </p>
          )}
          <h3 className="mt-5 font-semibold">Stage 1 admin actions</h3>
          {application.deletedAt ? (
            <p className="mt-3 text-sm font-semibold text-red-700">
              Restore this application before taking stage actions.
            </p>
          ) : (
            <StageActionForm
              action={adminStage1Action}
              applicationId={application.id}
              stage="Stage 1"
              availability={availability(1, stageOne?.status, Boolean(stageOneSubmission))} expectedSubmissionId={stageOneSubmission?.id ?? ''}
            />
          )}
        </ReviewStage>

        <ReviewStage order={2} current={application.currentStageOrder === 2} status={stageTwo?.status}>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <h2 className="font-bold">Stage 2 identity verification{stageTwoSubmission && ` · Version ${stageTwoSubmission.version} (latest)`}</h2>
            <StatusBadge status={stageTwo?.status ?? "Locked"} />
          </div>
          {sensitiveVisible && stageTwoSubmission && !canReviewStage2Identity && application.currentStageOrder >= 2 && application.currentStageOrder <= 8 && !["Hired", "Rejected", "Withdrawn"].includes(application.status) ? <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">Identity decisions are limited to an active reviewer with current recruitment assignment and document verification permission. Ask the primary administrator to check the reviewer role in <Link className="font-semibold underline" href="/hr/admin/users">user administration</Link> and the vacancy assignment in <Link className="font-semibold underline" href="/hr/admin/vacancies">vacancy management</Link>.</p> : null}
          {stageTwoSubmission ? (
            <div className="mt-4 space-y-5">
              {(identityReview || identityReviewSystemFailure) && <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-4 text-sm">
                <h3 className="font-bold text-indigo-950">Identity verification record · {identityReviewSystemFailure ? "Review unavailable" : identityReview?.status}</h3>
                {identityReviewSystemFailure && <p role="alert">Current identity evidence and storage custody could not be checked. Reload later or ask an administrator to check service health.</p>}
                {identityReview?.verification && <p className="mt-1">{identityReview.verification.documentKind} · {identityReview.verification.fileName} · verified {formatDateTime(identityReview.verification.verifiedAt)} by {identityReview.verification.reviewedByEmail ?? "authorized reviewer"}{identityReview.verification.expiresAt ? ` · expires ${formatDateTime(identityReview.verification.expiresAt)}` : " · no expiry recorded"}</p>}
                {identityReview && identityReview.history.length > 0 && <details className="mt-2"><summary className="cursor-pointer font-semibold">Inspection decision history ({identityReview.history.length})</summary><ul className="mt-2 space-y-1">{identityReview.history.map(event => <li key={event.eventId}>{event.documentKind}: inspected {formatDateTime(event.inspectedAt)} · {event.decision} recorded {formatDateTime(event.recordedAt)} · {event.source === "HISTORICAL_RECONCILIATION" ? "historical reconciliation" : "Stage 2"} · {event.reviewerEmail ?? "reviewer unavailable"}</li>)}</ul></details>}
              </div>}
              <div className="grid gap-4 md:grid-cols-2">
                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                  <h3 className="font-semibold">Identity details</h3>
                  <p>
                    Legal name: {String(stageTwoPayload.fullLegalName ?? "Not available")}
                  </p>
                  <p>DOB: {String(stageTwoPayload.dateOfBirth ?? "Not available")}</p>
                  <p>Gender: {String(stageTwoPayload.gender ?? "Not available")}</p>
                  <p>
                    Nationality: {String(stageTwoPayload.nationality ?? "Not available")}
                  </p>
                  <p>Residence: {String(stageTwoPayload.currentCity ?? "Not available")}</p>
                  <p>
                    Phone: {String(stageTwoPayload.applicantPhoneE164 ?? "Not available")}
                  </p>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                  <h3 className="font-semibold">Primary ID summary</h3>
                  <p>
                    Primary ID type:{" "}
                    {String(stageTwoPayload.primaryIdType ?? "Not available")}
                  </p>
                  <p>
                    Primary ID number:{" "}
                    {String(stageTwoPayload.primaryIdNumber ?? stageTwoPayload.primaryIdNumberMasked ?? "Not available")}
                  </p>
                  <p>
                    Authority:{" "}
                    {String(stageTwoPayload.primaryIdIssuingAuthority ?? "Not available")}
                  </p>
                  <p>
                    Issue date:{" "}
                    {String(stageTwoPayload.primaryIdIssueDate ?? "Not available")}
                  </p>
                  <p>
                    Expiry date:{" "}
                    {String(stageTwoPayload.primaryIdExpiryDate ?? "Not available")}
                  </p>
                </div>
                {stageTwoPayload.hasSecondaryId ? (
                  <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                    <h3 className="font-semibold">Secondary ID summary</h3>
                    <p>
                      Secondary ID type:{" "}
                      {String(stageTwoPayload.secondaryIdType ?? "Not available")}
                    </p>
                    <p>
                      Secondary ID number:{" "}
                      {String(stageTwoPayload.secondaryIdNumber ?? stageTwoPayload.secondaryIdNumberMasked ?? "Not available")}
                    </p>
                    <p>
                      Authority:{" "}
                      {String(
                        stageTwoPayload.secondaryIdIssuingAuthority ?? "Not available",
                      )}
                    </p>
                    <p>
                      Issue date:{" "}
                      {String(stageTwoPayload.secondaryIdIssueDate ?? "Not available")}
                    </p>
                    <p>
                      Expiry date:{" "}
                      {String(stageTwoPayload.secondaryIdExpiryDate ?? "Not available")}
                    </p>
                  </div>
                ) : null}
                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                  <h3 className="font-semibold">Emergency contact</h3>
                  <p>
                    Name: {String(stageTwoPayload.emergencyContactName ?? "Not available")}
                  </p>
                  <p>
                    Relationship:{" "}
                    {String(
                      stageTwoPayload.emergencyContactRelationship ?? "Not available",
                    )}
                  </p>
                  <p>
                    Phone:{" "}
                    {String(stageTwoPayload.emergencyContactPhoneE164 ?? "Not available")}
                  </p>
                  <p>
                    Address:{" "}
                    {String(stageTwoPayload.emergencyContactAddress ?? "Not available")}
                  </p>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                  <h3 className="font-semibold">Declaration / signature</h3>
                  <p>
                    Accuracy confirmed:{" "}
                    {stageTwoPayload.declarationAccuracy ? "Yes" : "No"}
                  </p>
                  <p>
                    Processing consent:{" "}
                    {stageTwoPayload.identityProcessingConsent ? "Yes" : "No"}
                  </p>
                  <p>
                    Signature:{" "}
                    {stageTwoSignature?.typedName ??
                      String(stageTwoPayload.signatureName ?? "Not available")}
                  </p>
                  <p>Signed: {formatDateTime(stageTwoSignature?.signedAt)}</p>
                </div>
              </div>
              <div>
                <h3 className="font-semibold">Uploaded Stage 2 documents</h3>
                <div className="mt-3 grid gap-3">
                  {stageTwoDocumentsWithAvailability.map(
                    ({ document, privateFileAvailable }) =>
                      document.uploadedDocument ? (
                        <article
                          className="rounded-2xl border border-slate-200 p-4"
                          key={document.id}
                        >
                          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                            <div>
                              <p className="font-semibold">
                                {document.uploadedDocument.kind}
                              </p>
                              <p className="text-sm text-slate-600">
                                {document.uploadedDocument.fileName} ·{" "}
                                {document.uploadedDocument.mimeType} ·{" "}
                                {document.uploadedDocument.sizeBytes} bytes
                              </p>
                              {!privateFileAvailable ? (
                                <p className="mt-2 text-sm font-semibold text-amber-700">
                                  Stored file missing from private storage. The
                                  upload record exists, but the file is not
                                  available on this server. Ask the candidate to
                                  re-upload, or restore the file from backup.
                                </p>
                              ) : null}
                            </div>
                            <AdminDocumentActions
                              url={`/api/admin/applications/${application.id}/uploads/${document.uploadedDocument.id}${canReviewStage2Identity && stageTwoSubmission && stage2InspectionByDocument.get(document.uploadedDocument.id)?.status === "READY" ? `?identityInspectionSubmissionId=${encodeURIComponent(stageTwoSubmission.id)}` : ""}`}
                              filename={document.uploadedDocument.fileName}
                              previewable={
                                privateFileAvailable &&
                                [
                                  "application/pdf",
                                  "image/jpeg",
                                  "image/png",
                                  "image/webp",
                                ].includes(document.uploadedDocument.mimeType)
                              }
                              available={privateFileAvailable}
                              viewLabel={canReviewStage2Identity && stage2InspectionByDocument.get(document.uploadedDocument.id)?.status === "READY" ? "Inspect exact identity file" : "View"}
                            />
                          </div>
                          {canReviewStage2Identity && stageTwoSubmission && ["Stage 2 Primary ID Document", "Stage 2 Secondary ID Document"].includes(document.uploadedDocument.kind) && stage2InspectionByDocument.get(document.uploadedDocument.id)?.status === "READY" ? (
                            <StageReviewForm review="identity" action={adminStage2IdentityVerificationAction} className="mt-4 grid gap-3 rounded-xl border border-indigo-200 bg-indigo-50 p-4 md:grid-cols-2">
                              <input type="hidden" name="applicationDbId" value={application.id} />
                              <input type="hidden" name="expectedSubmissionId" value={stageTwoSubmission.id} />
                              <input type="hidden" name="uploadedDocumentId" value={document.uploadedDocument.id} />
                              <label className="text-sm font-semibold">Document expiry date, if shown<input className="input mt-1" name="expiryDate" type="date" /></label>
                              <label className="flex items-center gap-2 text-sm font-semibold"><input name="noExpiry" type="checkbox" /> The exact document shows no expiry</label>
                              <label className="flex items-start gap-2 text-sm md:col-span-2"><input className="mt-1" name="qualifiedReviewer" type="checkbox" required /> I am qualified and authorized to assess this identity document.</label>
                              <label className="text-sm font-semibold md:col-span-2">Case-specific decision reason<textarea className="input mt-1 min-h-20" name="reason" minLength={10} maxLength={1000} required /></label>
                              <p className="text-xs text-slate-600 md:col-span-2">Stage 2 records identity verification only. It does not satisfy employment eligibility or right-to-work checks.</p>
                              <div className="flex flex-wrap gap-2 md:col-span-2">
                                <button className="btn btn-primary" name="decision" value="VERIFIED">Verify this identity document</button>
                                <button className="btn btn-secondary" name="decision" value="NOT_VERIFIED">Record not verified</button>
                              </div>
                            </StageReviewForm>
                          ) : canReviewStage2Identity && ["Stage 2 Primary ID Document", "Stage 2 Secondary ID Document"].includes(document.uploadedDocument.kind) && stage2InspectionByDocument.get(document.uploadedDocument.id)?.status !== "READY" ? <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">{documentInspectionIssueMessage((stage2InspectionByDocument.get(document.uploadedDocument.id)?.status ?? "SYSTEM_FAILURE") as DocumentInspectionIssue)}</p> : null}
                        </article>
                      ) : null,
                  )}
                </div>
              </div>
            </div>
          ) : (
            <p className="mt-3 text-sm text-slate-600">
              No Stage 2 submission found.
            </p>
          )}
          {stageTwo && sensitiveVisible && <Stage2SubmissionHistory stage={stageTwo} />}
          <h3 className="mt-5 font-semibold">Stage 2 admin actions</h3>
          {application.deletedAt ? (
            <p className="mt-3 text-sm font-semibold text-red-700">
              Restore this application before taking stage actions.
            </p>
          ) : (
            <StageActionForm
              action={adminStage2Action}
              applicationId={application.id}
              stage="Stage 2"
              availability={availability(2, stageTwo?.status, Boolean(stageTwoSubmission))} expectedSubmissionId={stageTwoSubmission?.id ?? ''}
            />
          )}
        </ReviewStage>

        {stageThree ? (
          <ReviewStage order={3} current={application.currentStageOrder === 3} status={stageThree?.status}>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <h2 className="font-bold">
                Stage 3 Screening / Interview / Assessment
              </h2>
              <StatusBadge status={stageThree.status} />
            </div>
            {application.deletedAt ? (
              <p className="mt-3 text-sm font-semibold text-red-700">
                Restore this application before taking Stage 3 actions.
              </p>
            ) : !isCurrentRecruitmentStage(application, 3) || !canManageScreening ? (
              <div className="mt-3">{screeningDraft ? <Stage3DraftSummary draft={screeningDraft} /> :
                <p className="text-sm">Read-only screening history.</p>}</div>
            ) : ["Approved", "Completed", "Rejected"].includes(stageThree.status) ? (
              <p className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm font-semibold text-slate-700">
                Stage 3 is {stageThree.status.toLowerCase()}; setup editing is
                closed for this stage.
              </p>
            ) : stageThree.status === "Locked" ? (
              <p className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm font-semibold text-slate-700">
                Stage 3 is locked until Stage 2 is approved. Release controls
                will appear when this stage becomes available.
              </p>
            ) : (
              <Stage3InstructionForm applicationId={application.id} saved={stageThreeMetadata} draft={screeningDraft} />
            )}
            <div className="mt-5 grid gap-4 lg:grid-cols-2">
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <h3 className="font-semibold">Released instructions</h3>
                <p className="mt-2 text-sm">
                  {stageThreeMetadata.title ?? "Not released"}
                </p>
                <p className="mt-2 whitespace-pre-wrap text-sm text-slate-700">
                  {stageThreeMetadata.instructions ??
                    "No instructions released yet."}
                </p>
                {stageThreeMetadata.releasedAt && <div className="mt-3 space-y-1 text-sm">
                  <div>Screening type · {stageThreeMetadata.screeningType}</div>
                  {stageThreeMetadata.interviewMode && stageThreeMetadata.interviewMode !== "Not applicable" &&
                    <div>Interview mode · {stageThreeMetadata.interviewMode}</div>}
                  {stageThreeMetadata.meetingLink && <div className="break-all">Meeting link · {stageThreeMetadata.meetingLink}</div>}
                  {stageThreeMetadata.location && <div>Location · {stageThreeMetadata.location}</div>}
                  {stageThreeMetadata.scheduledAt && <div>Scheduled time · {stageThreeMetadata.scheduledAt}</div>}
                  {stageThreeMetadata.deadlineAt && <div>Deadline · {stageThreeMetadata.deadlineAt}</div>}
                  {stageThreeMetadata.requiresCandidateResponse && <div>Candidate response required</div>}
                  {stageThreeMetadata.requiresUpload && <div>Assessment upload required{stageThreeMetadata.allowedUploadNote ? " · " + stageThreeMetadata.allowedUploadNote : ""}</div>}
                </div>}
                <p className="mt-2 text-xs text-slate-500">
                  Released: {stageThreeMetadata.releasedAt ?? "Not available"} · By:{" "}
                  {stageThreeMetadata.releasedByAdminEmail ?? "Not available"}
                </p>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <h3 className="font-semibold">Candidate response</h3>
                {stageThreeSubmission ? (
                  <div className="mt-2 text-sm">
                    {stageThreePayload.kind === 'assessment-response' ? (
                      currentAssessment && (canManageScreening || currentAssessment.evaluatorId === adminSession.id) ? <>
                        <p><strong>Assessment:</strong> {currentAssessment.assessmentType} · {currentAssessment.status.replaceAll('_', ' ')}</p>
                        <p className="whitespace-pre-wrap"><strong>Response:</strong> {assessmentResponse(stageThreeSubmission.payload, currentAssessment.id) ?? 'Not available'}</p>
                        <p>Submission v{stageThreeSubmission.version} · assessment version {String(stageThreePayload.assessmentVersion ?? 'Unavailable')}</p>
                      </> : <p>Assessment response is restricted to the active reviewer and assigned evaluator.</p>
                    ) : <>
                    <p>
                      <strong>Availability:</strong>{" "}
                      {String(stageThreePayload.availability ?? "Not available")}
                    </p>
                    <p className="whitespace-pre-wrap">
                      <strong>Message:</strong>{" "}
                      {String(stageThreePayload.responseMessage ?? "Not available")}
                    </p>
                    <p>
                      <strong>Declared accurate:</strong>{" "}
                      {stageThreePayload.declarationAccuracy ? "Yes" : "No"}
                    </p>
                    </>}
                    <p>
                      Submitted:{" "}
                      {formatDateTime(stageThreeSubmission.submittedAt)}
                    </p>
                  </div>
                ) : (
                  <p className="mt-2 text-sm text-slate-600">
                    No Stage 3 response submitted.
                  </p>
                )}
              </div>
            </div>
            <div className="mt-5">
              <h3 className="font-semibold">Uploaded Stage 3 files</h3>
              <div className="mt-3 grid gap-3">
                {stageThreeDocumentsWithAvailability.length ? (
                  stageThreeDocumentsWithAvailability.map(
                    ({ document, privateFileAvailable }) =>
                      document.uploadedDocument ? (
                        <article
                          className="rounded-2xl border border-slate-200 p-4"
                          key={document.id}
                        >
                          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                            <div>
                              <p className="font-semibold">
                                {document.uploadedDocument.kind}
                              </p>
                              <p className="text-sm text-slate-600">
                                {document.uploadedDocument.fileName} ·{" "}
                                {document.uploadedDocument.mimeType} ·{" "}
                                {document.uploadedDocument.sizeBytes} bytes
                              </p>
                              {!privateFileAvailable ? (
                                <p className="mt-2 text-sm font-semibold text-amber-700">
                                  Stored file missing from private storage. The
                                  upload record exists, but the file is not
                                  available on this server. Ask the candidate to
                                  re-upload, or restore the file from backup.
                                </p>
                              ) : null}
                            </div>
                            <AdminDocumentActions
                              url={`/api/admin/applications/${application.id}/uploads/${document.uploadedDocument.id}`}
                              filename={document.uploadedDocument.fileName}
                              previewable={
                                privateFileAvailable &&
                                [
                                  "application/pdf",
                                  "image/jpeg",
                                  "image/png",
                                  "image/webp",
                                ].includes(document.uploadedDocument.mimeType)
                              }
                              available={privateFileAvailable}
                            />
                          </div>
                        </article>
                      ) : null,
                  )
                ) : (
                  <p className="text-sm text-slate-600">No Stage 3 uploads.</p>
                )}
              </div>
            </div>
            {tools && <div className="mt-5">{tools.screening}</div>}
            <h3 className="mt-5 font-semibold">Stage 3 admin actions</h3>
            {application.deletedAt ? (
              <p className="mt-3 text-sm font-semibold text-red-700">
                Restore this application before taking stage actions.
              </p>
            ) : (
              <StageActionForm
                action={adminStage3Action}
                applicationId={application.id}
                stage="Stage 3"
                correctionAvailable={Boolean(stageThreeMetadata.releasedAt || latestStageThreeSubmission)}
                availability={availability(3, stageThree?.status, Boolean(instructionResponse))} expectedSubmissionId={latestStageThreeSubmission?.id ?? ''}
              />
            )}
          </ReviewStage>
        ) : tools?.screening}

        {(stageFour && stageFour.status !== "Locked") || offer || governedOffer || tools ? (
          <ReviewStage order={4} current={application.currentStageOrder === 4} status={stageFour?.status}>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <h2 className="font-bold">Stage 4 Offer Stage</h2>
              <StatusBadge
                status={offer?.status ?? stageFour?.status ?? "Locked"}
              />
            </div>
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <p>
                <strong>{offerHistory.issueLabel}:</strong> {formatDateTime(offerHistory.issuedAt)}
              </p>
              <p>
                <strong>Candidate decision:</strong>{" "}
                {offer?.status === "Accepted" || offer?.status === "Declined"
                  ? offer.status
                  : "Pending"}
              </p>
              <p>
                <strong>Decision time:</strong>{" "}
                {formatDateTime(offer?.candidateDecisionAt)}
              </p>
              <p>
                <strong>Stage 5:</strong> {stageFive?.status ?? "Locked"}
              </p>
              {offer?.candidateDecisionNote ? (
                <p className="md:col-span-2 whitespace-pre-wrap">
                  <strong>Candidate note:</strong> {offer.candidateDecisionNote}
                </p>
              ) : null}
            </div>
            {application.deletedAt ? (
              <p className="mt-3 text-sm font-semibold text-red-700">
                Restore this application before taking offer actions.
              </p>
            ) : (
              <div className="mt-4 space-y-3">
                {canWithdrawHistoricalOffer ? (
                  <form action={adminOfferAction}>
                    <input type="hidden" name="applicationDbId" value={application.id} />
                    <button className="btn btn-secondary" name="action" value="withdraw">Withdraw historical offer</button>
                  </form>
                ) : null}
              </div>
            )}
            {tools && <div className="mt-5">{tools.offers}</div>}
          </ReviewStage>
        ) : null}

        {(stageFive && stageFive.status !== "Locked") || application.currentStageOrder >= 5 || offer?.status === "Accepted" || agreement ? (
          <ReviewStage order={5} current={application.currentStageOrder === 5} status={stageFive?.status}>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between"><h2 className="font-bold">Stage 5 Agreement / onboarding · Employment Agreement + Role Schedule</h2><StatusBadge status={stageFive?.status ?? agreement?.status ?? "Locked"} /></div>
            {!offer || offer.status !== "Accepted" ? <p className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm font-semibold text-slate-700">Stage 5 release requires an accepted Stage 4 offer.</p> : null}
            {application.deletedAt ? <p className="mt-3 text-sm font-semibold text-red-700">Restore this application before taking Stage 5 actions.</p> : canEditAgreement && stage5DraftEditing ? (
              <Stage5DraftForm applicationId={application.id} agreementRevision={agreement?.updatedAt.toISOString() ?? ""} version={agreement?.version ?? 1} values={stage5DraftValues} inheritedDepartment={Boolean(acceptedTerms?.departmentNameSnapshot)} />
            ) : agreement?.status === "Draft" && agreement.draftDigest ? (
              <div className="mt-5 space-y-4 rounded-2xl border border-amber-200 bg-amber-50 p-4">
                <div><h3 className="font-bold">Saved Stage 5 draft · revision {agreement.draftVersion}</h3><p className="text-sm text-slate-700">This read-only summary shows persisted content. Review it before releasing to the candidate.</p></div>
                <dl className="grid gap-3 text-sm sm:grid-cols-2"><div><dt className="font-semibold">Agreement title</dt><dd>{agreement.title}</dd></div>{Object.entries(roleSchedule).map(([key,value]) => <div key={key}><dt className="font-semibold">{key.replaceAll(/([A-Z])/g," $1")}</dt><dd className="whitespace-pre-wrap">{value == null || value === "" ? "Not specified" : String(value)}</dd></div>)}</dl>
                <section><h4 className="font-semibold">Employment agreement</h4><p className="mt-1 whitespace-pre-wrap rounded-xl bg-white p-3 text-sm">{agreement.agreementText}</p></section>
                <div className="flex flex-wrap gap-2"><Link className="btn btn-secondary" href={`/admin/applications/${application.id}?stage5Edit=1`}>Edit Draft</Link>
                  <form action={adminStage5AgreementAction}><input type="hidden" name="applicationDbId" value={application.id} /><input type="hidden" name="action" value="release" /><input type="hidden" name="expectedAgreementRevision" value={agreement.updatedAt.toISOString()} /><input type="hidden" name="expectedDraftVersion" value={agreement.draftVersion} /><input type="hidden" name="expectedDraftDigest" value={agreement.draftDigest} /><button className="btn btn-primary" disabled={offer?.status !== "Accepted"}>Release to Candidate</button></form></div>
              </div>
            ) : agreement?.status === "Released" ? <div className="mt-5 rounded-2xl border border-green-200 bg-green-50 p-4"><h3 className="font-bold">Released agreement · v{agreement.version}</h3><p className="mt-1 whitespace-pre-wrap text-sm">{agreement.activeRevision?.agreementText ?? agreement.agreementText}</p></div>
              : <p className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm font-semibold text-slate-700">Agreement editing is unavailable. Check the accepted offer, current Stage 5 state, and your review assignment.</p>}
            <div className="mt-5 grid gap-4 lg:grid-cols-2">
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><h3 className="font-semibold">Released agreement summary</h3><p className="mt-2 text-sm">{agreement ? `${agreement.title} · v${agreement.version} · ${agreement.status}` : "No agreement draft yet."}</p><p className="mt-1 text-xs text-slate-500">Released: {formatDateTime(agreement?.releasedAt)} · By: {agreement?.releasedByAdminEmail ?? "Not available"}</p></div>
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><h3 className="font-semibold">Candidate submission and signature</h3>{stageFiveSubmission ? <div className="mt-2 text-sm"><p>Submitted: {formatDateTime(stageFiveSubmission.submittedAt)}</p><p>Version: {stageFiveSubmission.version}</p><p>Signature: {stageFiveSignature?.confirmed ? "Confirmed" : "Missing"} · Signed: {formatDateTime(stageFiveSignature?.signedAt)}</p></div> : <p className="mt-2 text-sm text-slate-600">No Stage 5 submission found.</p>}</div>
            </div>
            {availability(5, stageFive?.status, Boolean(stageFiveSubmission)) !== "read-only" && <h3 className="mt-5 font-semibold">Stage 5 review decisions</h3>}
            <StageActionForm action={adminStage5Action} applicationId={application.id} stage="Stage 5" availability={availability(5, stageFive?.status, Boolean(stageFiveSubmission && agreement?.status === "Submitted" && stageFiveSignature?.confirmed))} expectedSubmissionId={stageFiveSubmission?.id ?? ''} />
          </ReviewStage>
        ) : null}

        {(stageSix && stageSix.status !== "Locked") || application.currentStageOrder >= 6 ? (
          <ReviewStage order={6} current={application.currentStageOrder === 6} status={stageSix?.status}>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between"><h2 className="font-bold">Stage 6 Onboarding Form</h2><StatusBadge status={stageSix?.status ?? "Locked"} /></div>
            <div className="mt-5 grid gap-4 lg:grid-cols-2">
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><h3 className="font-semibold">Submission summary</h3>{stageSixSubmission ? <div className="mt-3 grid gap-2 text-sm"><p><strong>Submitted:</strong> {formatDateTime(stageSixSubmission.submittedAt)}</p><p><strong>Version:</strong> {stageSixSubmission.version}</p><p><strong>Candidate:</strong> {formatField(stageSixPayload.fullLegalName)} · {formatField(stageSixPayload.email)}</p><p><strong>Start readiness:</strong> {formatField(stageSixPayload.confirmedStartDate)} · {formatField(stageSixPayload.workModeReadiness)}</p><p><strong>Next of kin:</strong> {formatField(stageSixPayload.nextOfKinName)} / {formatField(stageSixPayload.nextOfKinRelationship)}</p><p><strong>Emergency contact:</strong> {formatField(stageSixPayload.emergencyContactName)} / {formatField(stageSixPayload.emergencyContactPhone)}</p></div> : <p className="mt-2 text-sm text-slate-600">No Stage 6 onboarding submission found.</p>}</div>
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><h3 className="font-semibold">Electronic signature</h3>{stageSixSignature ? <div className="mt-2 space-y-1 text-sm"><p><strong>Typed name:</strong> {formatField(stageSixSignature.typedName)}</p><p><strong>Confirmed:</strong> {yesNo(stageSixSignature.confirmed)}</p><p><strong>Signed:</strong> {formatDateTime(stageSixSignature.signedAt)}</p></div> : <p className="mt-2 text-sm text-slate-600">No Stage 6 signature found.</p>}</div>
            </div>
            {stageSixSubmission ? <div className="mt-5 space-y-5">
              <h3 className="font-semibold">Complete employee onboarding information</h3>
              <InfoGrid rows={[
                ["Full legal name", stageSixPayload.fullLegalName], ["Preferred name", stageSixPayload.preferredName],
                ["Date of birth", stageSixPayload.dateOfBirth], ["Residential address", stageSixPayload.residentialAddress],
                ["Current city", stageSixPayload.currentCity], ["State of residence", stageSixPayload.stateOfResidence],
                ["Nationality", stageSixPayload.nationality], ["Phone number", stageSixPayload.phoneNumber],
                ["Email", stageSixPayload.email], ["Confirmed start date", stageSixPayload.confirmedStartDate],
                ["Preferred start-date notes", stageSixPayload.preferredStartDateNotes], ["Work mode readiness", stageSixPayload.workModeReadiness],
                ["Equipment needs", stageSixPayload.equipmentNeeds], ["Internet/power readiness", stageSixPayload.internetPowerReadiness],
                ["Orientation availability", stageSixPayload.availabilityForOrientation], ["Emergency start constraints", stageSixPayload.emergencyStartConstraints],
                ["Next of kin name", stageSixPayload.nextOfKinName], ["Next of kin relationship", stageSixPayload.nextOfKinRelationship],
                ["Next of kin phone", stageSixPayload.nextOfKinPhone], ["Next of kin email", stageSixPayload.nextOfKinEmail],
                ["Next of kin address", stageSixPayload.nextOfKinAddress], ["Emergency contact name", stageSixPayload.emergencyContactName],
                ["Emergency contact relationship", stageSixPayload.emergencyContactRelationship], ["Emergency contact phone", stageSixPayload.emergencyContactPhone],
                ["Emergency contact address", stageSixPayload.emergencyContactAddress],
                ["Pension provider", stageSixPayload.pensionProvider],
                ["National identification number", stageSixPayload.nationalIdentificationNumber ?? stageSixPayload.nationalIdentificationNumberMasked],
                ["Statutory contribution notes", stageSixPayload.statutoryContributionNotes],
              ]} />
            </div> : null}
            <div className="mt-5 rounded-2xl border border-slate-200 p-4"><h3 className="font-semibold">Onboarding documents</h3><div className="mt-3 grid gap-3 md:grid-cols-2">{stageSixDocumentsWithAvailability.length ? stageSixDocumentsWithAvailability.map(({ document, privateFileAvailable }) => document.uploadedDocument ? <article className="rounded-xl border border-slate-200 bg-slate-50 p-3" key={document.id}><p className="text-sm font-semibold">{document.uploadedDocument.kind}</p><p className="text-xs text-slate-600">{document.uploadedDocument.fileName} · {document.uploadedDocument.mimeType}</p><AdminDocumentActions url={`/api/admin/applications/${application.id}/uploads/${document.uploadedDocument.id}`} filename={document.uploadedDocument.fileName} previewable={privateFileAvailable && ["application/pdf","image/jpeg","image/png","image/webp"].includes(document.uploadedDocument.mimeType)} available={privateFileAvailable} /></article> : null) : <p className="text-sm text-slate-600">No Stage 6 documents uploaded.</p>}</div></div>
            <div className="mt-5 rounded-xl border border-indigo-200 bg-indigo-50 p-4 text-sm"><h3 className="font-semibold text-indigo-950">Required verification before Stage 6 approval</h3><p className="mt-2"><strong>Stage 2 identity:</strong> {identityReviewSystemFailure ? "System could not confirm current status" : identityReview?.status ?? "Not reviewed"}{identityReview?.verification?.expiresAt && identityReview.verification.expiresAt <= new Date() ? " · expired" : ""}. <Link className="underline" href={`/hr/recruitment/${application.id}#stage-2`}>Open Stage 2 identity review</Link>.</p><p className="mt-2"><strong>Employment eligibility:</strong> {handoverRequirementStates.filter(item => item.definition?.key === "RIGHT_TO_WORK").map(item => `${item.status === "VERIFIED" && item.expiresAt && item.expiresAt <= new Date() ? "Expired" : item.status.replaceAll("_", " ")}${item.expiresAt ? ` · expires ${formatDateTime(item.expiresAt)}` : ""}`).join(", ") || "Not configured"}. {handover && <Link className="underline" href={`/hr/admin/handovers/${handover.id}`}>Open document inspection and eligibility review</Link>}</p></div>
            <h3 className="mt-5 font-semibold">Stage 6 admin actions</h3>
            {application.deletedAt ? <p className="mt-3 text-sm font-semibold text-red-700">Restore this application before taking Stage 6 actions.</p> : <StageActionForm action={adminStage6Action} applicationId={application.id} stage="Stage 6" availability={availability(6, stageSix?.status, Boolean(stageSixSubmission && stageSixSignature?.confirmed))} expectedSubmissionId={stageSixSubmission?.id ?? ''} />}
          </ReviewStage>
        ) : null}


        {(stageSeven && stageSeven.status !== "Locked") || application.currentStageOrder >= 7 ? (
          <ReviewStage order={7} current={application.currentStageOrder === 7} status={stageSeven?.status}>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between"><h2 className="font-bold">Stage 7 Policy, Privacy, and Access Acknowledgements</h2><StatusBadge status={stageSeven?.status ?? "Locked"} /></div>
            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><h3 className="font-semibold">Acknowledgement summary</h3>{stageSevenSubmission ? <div className="mt-3 grid gap-2 text-sm"><p><strong>Submitted:</strong> {formatDateTime(stageSevenSubmission.submittedAt)}</p><p><strong>Version:</strong> {stageSevenSubmission.version}</p><p className="whitespace-pre-wrap"><strong>Candidate note:</strong> {formatField(stageSevenPayload.candidateNote)}</p>{[["privacyAcknowledgement","Data privacy"],["policyAcknowledgement","Company policy"],["confidentialityAcknowledgement","Confidentiality"],["systemAccessAcknowledgement","System access/property"],["communicationAcknowledgement","Communication/conduct"],["finalDeclaration","Final declaration"],["finalHrApprovalUnderstanding","Stage 8 understanding"],["electronicSignatureConsent","E-signature consent"]].map(([key,label]) => <p key={key}><strong>{label}:</strong> {yesNo(Boolean(stageSevenSections[key]))}</p>)}</div> : <p className="mt-2 text-sm text-slate-600">No Stage 7 acknowledgement submission found.</p>}</div>
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><h3 className="font-semibold">Electronic signature</h3>{stageSevenSignature ? <div className="mt-2 space-y-1 text-sm"><p><strong>Typed name:</strong> {formatField(stageSevenSignature.typedName)}</p><p><strong>Confirmed:</strong> {yesNo(stageSevenSignature.confirmed)}</p><p><strong>Signed:</strong> {formatDateTime(stageSevenSignature.signedAt)}</p></div> : <p className="mt-2 text-sm text-slate-600">No Stage 7 signature found.</p>}</div>
            </div>
            {stageSeven?.approvals?.length ? <div className="mt-4 rounded-2xl border border-slate-200 p-4"><h3 className="font-semibold">Review history</h3><div className="mt-3 space-y-2 text-sm">{stageSeven.approvals.map((approval) => <p key={approval.id}><strong>{approval.action}</strong> by {approval.adminEmail} on {formatDateTime(approval.createdAt)}{approval.notes ? " · Notes recorded" : ""}</p>)}</div></div> : null}
            <div className="mt-5 rounded-xl border border-indigo-200 bg-indigo-50 p-4 text-sm"><h3 className="font-semibold text-indigo-950">Verification rechecked before Stage 8</h3><p className="mt-2"><strong>Identity:</strong> {identityReviewSystemFailure ? "System status unavailable" : identityReview?.status ?? "Not reviewed"}. <Link className="underline" href={`/hr/recruitment/${application.id}#stage-2`}>Open Stage 2 review</Link>.</p><p className="mt-2"><strong>Employment eligibility:</strong> {handoverRequirementStates.filter(item => item.definition?.key === "RIGHT_TO_WORK").map(item => item.status.replaceAll("_", " ")).join(", ") || "Not configured"}. {handover && <Link className="underline" href={`/hr/admin/handovers/${handover.id}`}>Open HR handover resolution</Link>}</p></div>
            <h3 className="mt-5 font-semibold">Stage 7 admin actions</h3>
            {application.deletedAt ? <p className="mt-3 text-sm font-semibold text-red-700">Restore this application before taking Stage 7 actions.</p> : <StageActionForm action={adminStage7Action} applicationId={application.id} stage="Stage 7" availability={availability(7, stageSeven?.status, Boolean(stageSevenSubmission && stageSevenSignature?.confirmed))} expectedSubmissionId={stageSevenSubmission?.id ?? ''} />}
          </ReviewStage>
        ) : null}

        {(stageEight && stageEight.status !== "Locked") || application.currentStageOrder >= 8 ? (
          <ReviewStage order={8} current={application.currentStageOrder === 8} status={stageEight?.status}>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between"><div><h2 className="font-bold">Stage 8 Final HR Approval</h2><p className="mt-1 text-sm text-slate-600">Controlled HR gate for employee-file readiness and final hiring completion.</p></div><StatusBadge status={stageEight?.status ?? "Locked"} /></div>
            <section className="mt-4 rounded-2xl border border-indigo-200 bg-indigo-50 p-4">
              <h3 className="font-bold text-indigo-950">Workflow evidence summary</h3>
              <p className="mt-1 text-xs text-indigo-900">Context for locating records. The authoritative readiness list below determines the final decision; any additional evidence shown here does not override it.</p>
              <div className="mt-3 grid gap-2 text-sm">
                {[stageOne, stageTwo, stageThree, stageFour, stageFive, stageSix, stageSeven].map((stage, idx) => <p key={idx}><strong>Stage {idx + 1} and current submission:</strong> {finalStageEvidenceStatus(stage, idx + 1)}</p>)}
                <p><strong>Exact approved and accepted offer version:</strong> {exactAcceptedOfferReady ? "Satisfied" : `Outstanding · current offer status ${governedOffer?.status ?? "missing"}; reconcile approval and candidate acceptance for the same current version in the offer workspace`}</p>
                <p><strong>Exact signed agreement revision and approval:</strong> {exactSignedAgreementReady ? "Satisfied" : `Outstanding · current agreement status ${agreement?.status ?? "missing"}; resolve the signed active revision and matching Stage 5 approval`}</p>
                <p><strong>Identity verification:</strong> {identityReviewSystemFailure ? "SYSTEM_FAILURE · identity evidence and exact storage version could not be checked" : identityReview?.status ?? "Not available to this reviewer"}{identityReview?.verification ? ` · ${identityReview.verification.documentKind} · ${identityReview.verification.source === "HISTORICAL_RECONCILIATION" ? "historical reconciliation" : "Stage 2 review"} · reviewed ${formatDateTime(identityReview.verification.verifiedAt)} by ${identityReview.verification.reviewedByEmail ?? "authorized reviewer"}${identityReview.verification.expiresAt ? ` · expires ${formatDateTime(identityReview.verification.expiresAt)}` : " · no expiry recorded"}` : !identityReviewSystemFailure ? " · inspect the exact current Stage 2 identity file and record an authorized decision" : ""}</p>
                {identityReview?.verification && <p><strong>Verified document reference:</strong> {identityReview.verification.fileName} · version {identityReview.verification.storageVersionId ?? "unavailable"}</p>}
                {identityReview?.history.map(event => <p key={event.eventId}><strong>Identity decision history:</strong> {event.documentKind} · inspected {formatDateTime(event.inspectedAt)} · {event.decision} · {event.source === "HISTORICAL_RECONCILIATION" ? "historical reconciliation" : "Stage 2"} · {formatDateTime(event.recordedAt)} · {event.reviewerEmail ?? "reviewer unavailable"}</p>)}
                {handoverRequirementStates.filter(item => item.definition?.key === "RIGHT_TO_WORK").map(item => <p key={item.id}><strong>Employment eligibility (RIGHT_TO_WORK):</strong> {item.status}{item.expiresAt ? ` · expires ${formatDateTime(item.expiresAt)}` : ""}{item.status === "VERIFIED" ? " · separately verified" : " · resolve through the authorized handover eligibility review; identity verification does not satisfy this requirement"}{handover && <Link className="ml-1 underline" href={`/hr/admin/handovers/${handover.id}`}>Open handover</Link>}</p>)}
                {handover && !handoverRequirementStates.some(item => item.definition?.key === "RIGHT_TO_WORK") && <p><strong>Employment eligibility (RIGHT_TO_WORK):</strong> Not started · resolve through the authorized handover review. No jurisdiction-specific criteria are assumed. <Link className="underline" href={`/hr/admin/handovers/${handover.id}`}>Open handover</Link></p>}
                {handoverRequirementStates.filter(item => item.blocking && item.status !== "VERIFIED" && item.definition?.key !== "RIGHT_TO_WORK" && item.definition?.key !== "IDENTITY").map(item => <p key={item.id}><strong>{item.definition?.name ?? "Mandatory handover requirement"}:</strong> {item.status}{handover && <Link className="ml-1 underline" href={`/hr/admin/handovers/${handover.id}`}>Open resolution</Link>}</p>)}
                <p><strong>Screening and assessment resolution:</strong> {screeningOutstanding ? <>Outstanding · resolve pending interviews or assessments in <a className="underline" href="#screening">screening evidence</a>.</> : screening ? "No pending screening or assessment resolution." : "Not available for this organization."}</p>
                {handoverRequirementStates.some(item => item.blocking && item.status !== "VERIFIED") && handover && <p><Link className="underline" href={`/hr/admin/handovers/${handover.id}`}>Open HR handover requirements</Link></p>}
                {!sensitiveVisible && <p>Identity-document details are hidden because this account lacks sensitive-document access.</p>}
              </div>
            </section>
            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><h3 className="font-semibold">All-stage completion summary</h3><div className="mt-3 grid gap-2 text-sm">{[stageOne, stageTwo, stageThree, stageFour, stageFive, stageSix, stageSeven, stageEight].map((stage, idx) => <p key={idx}><strong>Stage {idx + 1}:</strong> {stage?.status ?? "Missing"}</p>)}<p><strong>Offer accepted:</strong> {yesNo(offer?.status === "Accepted")}</p><p><strong>Overall application status:</strong> {application.status}</p><p><strong>Current stage:</strong> {application.currentStageOrder}</p></div></div>
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><h3 className="font-semibold">Employee-file readiness record</h3>{stageEightSubmission ? <div className="mt-3 space-y-2 text-sm"><p><strong>Recorded:</strong> {formatDateTime(stageEightSubmission.submittedAt)}</p><p><strong>Checklist version:</strong> {formatField(stageEightPayload.checklistVersion)}</p><p className="whitespace-pre-wrap"><strong>Final HR notes:</strong> {formatField(stageEight.approvals?.[0]?.notes)}</p><p className="whitespace-pre-wrap"><strong>Candidate-facing note:</strong> {formatField(stageEightPayload.candidateFacingNote)}</p></div> : <p className="mt-2 text-sm text-slate-600">No final HR approval checklist has been recorded.</p>}</div>
            </div>
            {stageEight?.approvals?.length ? <div className="mt-4 rounded-2xl border border-slate-200 p-4"><h3 className="font-semibold">Stage 8 decision history</h3><div className="mt-3 space-y-2 text-sm">{stageEight.approvals.map((approval) => <p key={approval.id}><strong>{approval.action}</strong> by {approval.adminEmail} on {formatDateTime(approval.createdAt)}{approval.notes ? " · Private notes recorded" : ""}</p>)}</div></div> : null}
            <h3 className="mt-5 font-semibold">Stage 8 admin final decision</h3>
            {application.deletedAt ? <p className="mt-3 text-sm font-semibold text-red-700">Restore this application before taking Stage 8 actions.</p> : availability(8, stageEight?.status, true) === "ready" ? <Stage8FinalApprovalForm applicationId={application.id} expectedSubmissionId={stageEightSubmission?.id ?? ''} /> : null}
            {!application.deletedAt && application.status === "Rejected" && application.currentStageOrder === 8 && stageEight?.status === "Rejected" && adminSession.isPrimaryAdmin && auth.roles.includes("ADMIN")
              ? <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4"><p className="mb-3 text-sm">Reopening returns this application to final review. Prior rejection history and outstanding requirements remain in place.</p><Stage8ReopenConfirmation applicationId={application.id} /></div>
              : null}
          </ReviewStage>
        ) : null}

        <section hidden={!adminSession.isPrimaryAdmin} className="card mt-6 border border-red-200 bg-red-50 p-5">
          <h2 className="font-bold text-red-800">Danger zone</h2>
          {application.deletedAt ? (
            <div className="mt-4 space-y-4">
              <p className="text-sm">
                Deleted {formatDateTime(application.deletedAt)} by{" "}
                {application.deletedByAdminEmail ?? "unknown admin"}. Reason:{" "}
                {application.deleteReason || "No reason provided"}.
              </p>
              <form action={restoreApplicationAction}>
                <input
                  type="hidden"
                  name="applicationDbId"
                  value={application.id}
                />
                <button className="btn btn-secondary">
                  Restore application
                </button>
              </form>
              <form
                action={permanentlyDeleteApplicationAction}
                className="space-y-3 rounded border border-red-300 bg-white p-4"
              >
                <input
                  type="hidden"
                  name="applicationDbId"
                  value={application.id}
                />
                <p className="font-semibold text-red-800">
                  This permanently deletes the application and cannot be undone.
                </p>
                <label className="block text-sm font-semibold">
                  Type {application.applicationId} to confirm permanent delete
                </label>
                <input
                  className="input"
                  name="confirmationApplicationId"
                  placeholder={application.applicationId}
                  required
                />
                <button className="btn btn-secondary" disabled title="Permanent deletion remains disabled to preserve linked records.">
                  Permanently delete (unavailable)
                </button>
              </form>
            </div>
          ) : (
            <form
              action={softDeleteApplicationAction}
              className="mt-4 space-y-3"
            >
              <input
                type="hidden"
                name="applicationDbId"
                value={application.id}
              />
              <label className="block text-sm font-semibold">
                Optional reason
              </label>
              <textarea className="input" name="deleteReason" maxLength={500} />
              <label className="flex items-center gap-2 text-sm font-semibold">
                <input
                  type="checkbox"
                  name="confirmDelete"
                  value="DELETE"
                  required
                />{" "}
                Confirm moving this application to deleted records
              </label>
              <button className="btn btn-secondary">
                Move to deleted records
              </button>
            </form>
          )}
        </section>

        <details className="card mt-6 p-5">
          <summary className="cursor-pointer font-bold">Email history</summary>
          {stageNotices.map(notice => (
            <p key={notice.id} className="mt-2 text-sm">
              {formatDateTime(notice.createdAt)} · {notice.title} · {notice.outcome}
            </p>
          ))}
          {application.emails.map((email: EmailNotification) => (
            <p key={email.id}>
              {formatDateTime(email.createdAt)} · {email.template} ·{" "}
              {email.status} · {email.toEmail}
            </p>
          ))}
          {!stageNotices.length && !application.emails.length && <p>No email history found.</p>}
        </details>

        <details className="card mt-6 p-5">
          <summary className="cursor-pointer font-bold">Audit logs</summary>
          {application.auditLogs.length > 0 ? (
            application.auditLogs.map((log: AuditLog) => (
              <p key={log.id}>
                {formatDateTime(log.createdAt)} · {log.actorType} · {log.action}
              </p>
            ))
          ) : (
            <p>No audit logs found.</p>
          )}
        </details>
        {tools && <div className="mt-6">{tools.history}</div>}
      </div>
    </div>
  );
}
