// Shared renderer for the authorized HRMS workspace.
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { Prisma } from "@prisma/client";

import { AdminLogoutButton } from "@/components/AdminLogoutButton";
import { StatusBadge } from "@/components/StatusBadge";
import { prisma } from "@/lib/prisma";
import { offerHistoryDisplay } from "@/lib/hr/recruitment/offer-history-display";
import { stageOneCorrectionFields, stageOneCorrectionLabels } from "@/lib/hr/recruitment/candidate-corrections";
import { assessmentResponse } from "@/lib/hr/recruitment/candidate-assessments";
import { formatEmploymentStart } from "@/lib/hr/recruitment/employment-start";
import { requireRecruitmentRead, canReadRecruitmentSensitive, canManageRecruitmentStage } from "@/lib/hr/recruitment/stage-access";
import { requireIndependentCompanyApproval } from "@/lib/hr/recruitment/final-hiring";
import {
  privateUploadConfigurationStatus,
  privateUploadDiagnostic,
} from "@/lib/storage";
import {
  parseStage3Metadata,
  parseStage5RoleSchedule,
  stage3InterviewModes,
  stage3ScreeningTypes,
} from "@/lib/hiring";
import {
  adminStage1Action,
  permanentlyDeleteApplicationAction,
  restoreApplicationAction,
  softDeleteApplicationAction,
  adminStage2Action,
  adminStage3Action,
  adminStage3InstructionAction,
  adminOfferAction,
  adminStage5AgreementAction,
  adminStage5Action,
  adminStage6Action,
  adminStage7Action,
  adminStage8Action,
} from "../actions";
import { AdminDocumentActions } from "./AdminDocumentActions";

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

async function StageActionForm({
  action,
  applicationId,
  stage,
  expectedSubmissionId,
}: {
  action: (formData: FormData) => void | Promise<void>;
  applicationId: string;
  stage: string;
  expectedSubmissionId: string;
}) {
  if (!(await canManageRecruitmentStage(applicationId, Number(stage.replace('Stage ', ''))))) return <p className="mt-3 text-sm">Read-only stage history.</p>;
  return (
    <form action={action} className="mt-4 flex flex-wrap gap-2">
      <input type="hidden" name="applicationDbId" value={applicationId} />
      <input type="hidden" name="expectedSubmissionId" value={expectedSubmissionId} />
      <input
        className="input max-w-xs"
        name="notes"
        placeholder="Optional private notes"
      />
      {(stage === 'Stage 1' || stage === 'Stage 5') && <label className="block w-full text-sm font-semibold">Candidate instructions for a correction
        <textarea className="input mt-1" name="candidateInstructions" maxLength={500} />
      </label>}
      {stage === 'Stage 1' && <fieldset className="w-full space-y-1">
        <legend className="text-sm font-semibold">Fields to correct</legend>
        {stageOneCorrectionFields.map(field => <label className="mr-4 inline-flex gap-2 text-sm" key={field}>
          <input name="correctionFields" type="checkbox" value={field} /> {stageOneCorrectionLabels[field]}
        </label>)}
      </fieldset>}
      <button className="btn btn-secondary" name="action" value="approve">
        Approve {stage}
      </button>
      <button className="btn btn-secondary" name="action" value="correction">
        Request correction
      </button>
      <button
        className="btn btn-secondary"
        name="action"
        value="reject"
      >
        Reject {stage}
      </button>
    </form>
  );
}


async function Stage8FinalApprovalForm({ applicationId, expectedSubmissionId }: { applicationId: string; expectedSubmissionId: string }) {
  if (!(await canManageRecruitmentStage(applicationId, 8))) return <p className="mt-3 text-sm">Read-only final approval history.</p>;
  const user = await requireRecruitmentRead(applicationId);
  const scope = { applicationId, organizationId: user.organizationId };
  const [handover, finalStage, independentApproval] = await Promise.all([
    prisma.hrRecruitmentHandover.findFirst({ where: scope, select: { id: true } }),
    prisma.hiringStage.findFirst({ where: { applicationId, stageOrder: 8 }, select: { status: true } }),
    prisma.$transaction((tx) => requireIndependentCompanyApproval(tx, { ...scope, actorUserId: user.id })).catch(() => null),
  ]);
  if (!finalStage || !["Available", "Correction Requested"].includes(finalStage.status)) {
    return <p className="mt-3 text-sm">No final review decision is currently available.</p>;
  }
  const checklist: Array<[string, string[]]> = [
    ["Application review complete", ["Stage 1 application reviewed", "Candidate identity and contact information reviewed", "Role applied/offered is consistent"]],
    ["Screening and offer complete", ["Stage 3 screening/assessment completed or approved", "Stage 4 offer accepted", "Stage 5 employment agreement approved"]],
    ["Onboarding complete", ["Stage 6 onboarding form approved", "Required onboarding documents reviewed", "Payroll/statutory handling reviewed according to current app limitations", "Emergency/next-of-kin details reviewed"]],
    ["Policy and access acknowledgements complete", ["Stage 7 policy/privacy/access acknowledgements approved", "Confidentiality acknowledgement completed", "System access/property acknowledgement completed"]],
    ["Employee file readiness", ["Employee file is ready for HR records", "Start date is confirmed or ready for HR scheduling", "Reporting manager/work mode reviewed", "Any role schedule notes reviewed", "Any outstanding HR conditions have been resolved or documented"]],
    ["Final HR declaration", ["Admin confirms final HR review is complete", "Admin confirms the workflow can be marked completed/hired"]],
  ];
  const names = ["stage1ApplicationReviewed", "candidateIdentityReviewed", "roleConsistencyReviewed", "stage3ScreeningApproved", "stage4OfferAccepted", "stage5AgreementApproved", "stage6OnboardingApproved", "onboardingDocumentsReviewed", "payrollStatutoryHandlingReviewed", "emergencyDetailsReviewed", "stage7AcknowledgementsApproved", "confidentialityAcknowledgementCompleted", "systemAccessAcknowledgementCompleted", "employeeFileReady", "startDateReady", "reportingManagerWorkModeReviewed", "roleScheduleNotesReviewed", "outstandingConditionsResolved", "finalHrReviewComplete", "workflowCanBeMarkedHired"];
  let index = 0;
  return <form action={adminStage8Action} className="mt-4 space-y-5 rounded-2xl border border-blue-200 bg-blue-50 p-4">
    <input type="hidden" name="expectedSubmissionId" value={expectedSubmissionId} />
    <input type="hidden" name="applicationDbId" value={applicationId} />
    <input type="hidden" name="expectedHiringEvidenceDigest" value={independentApproval?.snapshot.evidenceDigest ?? ""} />
    {handover && <p className="text-sm"><a className="underline" href={`/hr/admin/handovers/${handover.id}`}>Review linked eligibility requirements and inspections</a></p>}
    <p className="text-sm font-semibold text-blue-950">{independentApproval ? "Independent company approval is current. Complete the HR checklist to finalize." : "Final approval is blocked pending independent company approval and current eligibility evidence."}</p>
    <div className="grid gap-4 lg:grid-cols-2">{checklist.map(([group, items]) => <section className="rounded-2xl border border-blue-100 bg-white p-4" key={group}><h4 className="font-bold text-slate-950">{group}</h4><div className="mt-3 space-y-2">{items.map((label) => { const name = names[index++]; return <label className="flex gap-2 text-sm font-semibold text-slate-700" key={name}><input name={name} type="checkbox" /> {label}</label>; })}</div></section>)}</div>
    <label className="block text-sm font-semibold">Optional final HR notes (admin-only)<textarea className="input mt-1 min-h-24" name="finalHrNotes" maxLength={1500} /></label>
    <label className="block text-sm font-semibold">Optional candidate-facing note<textarea className="input mt-1 min-h-20" name="candidateFacingNote" maxLength={1000} /></label>
    <div className="flex flex-wrap gap-2"><button className="btn btn-primary disabled:opacity-50" name="action" value="finalize" disabled={!independentApproval}>Finalize Stage 8 and mark hired</button><button className="btn btn-secondary" name="action" value="correction">Request Stage 8 correction</button><button className="btn btn-secondary" name="action" value="reject">Reject at final review</button></div>
  </form>;
}

function actionBanner(params: Record<string, string | undefined>) {
  const messages: string[] = [];
  if (params.success === "approved")
    messages.push("Stage 1 was approved and Stage 2 is now available.");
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
    messages.push("Stage 2 was approved and Stage 3 is now available.");
  if (params.success === "stage2_already_approved")
    messages.push("Stage 2 is already approved.");
  if (params.success === "stage2_correction")
    messages.push("Stage 2 correction was requested.");
  if (params.success === "stage2_rejected")
    messages.push("Stage 2 was rejected.");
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
  if (params.error === "stage8_validation") messages.push("Complete all required final HR checklist items before finalizing Stage 8.");
  if (params.error === "stage8_evidence_or_company_approval") messages.push("Final review is blocked. Confirm the current accepted evidence, required inspections and independent company approval.");
  if (params.error === "stage8_prior_stages_incomplete") messages.push("Stage 8 cannot be finalized until Stages 1–7 are approved/completed and the offer is accepted.");
  if (params.error === "stage8_reopen_not_supported") messages.push("Rejected Stage 8 records cannot be finalized without a supported reopening workflow.");
  if (params.warning === "email_failed")
    messages.push(
      "Stage 1 was approved, but the unlock email could not be sent. Please retry email delivery or contact the candidate manually.",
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
  const adminSession = await requireRecruitmentRead(resolvedParams.id);
  console.info("adminSessionPresentOnPageLoad", {
    page: "/admin/applications/[id]",
    present: Boolean(adminSession),
  });
  if (!adminSession) redirect("/admin/login");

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
  const stageThreeSubmission = stageThree?.submissions[0];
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
  const [canManageScreening, canManageOffer, canManageAgreement, governedOffer] = await Promise.all([
    canManageRecruitmentStage(application.id, 3), canManageRecruitmentStage(application.id, 4), canManageRecruitmentStage(application.id, 5),
    prisma.hrRecruitmentOffer.findFirst({ where: { applicationId: application.id, organizationId: adminSession.organizationId }, select: {
      id: true, activeVersionId: true, acceptedVersionId: true,
      acceptedVersion: true,
      approvals: { select: { offerVersionId: true, decision: true, decidedAt: true } },
      deliveries: { select: { offerVersionId: true, createdAt: true } },
      acceptances: { select: { offerVersionId: true, acceptedAt: true } },
    } }),
  ]);
  const currentAssessment = stageThreePayload.kind === 'assessment-response' && typeof stageThreePayload.assessmentId === 'string'
    ? await prisma.hrAssessment.findFirst({ where: { id: stageThreePayload.assessmentId, organizationId: adminSession.organizationId,
      applicationId: application.id }, select: { id: true, status: true, assessmentType: true, evaluatorId: true } })
    : null;
  const offerHistory = offerHistoryDisplay(governedOffer, {
    approvedAt: application.stages.find(stage => stage.stageOrder === 4)?.approvals.find(approval => approval.action === 'Approved')?.createdAt,
    releasedAt: offer?.releasedAt, candidateDecisionAt: offer?.candidateDecisionAt,
  });
  const canWithdrawHistoricalOffer = canManageOffer && !governedOffer && offer?.status === "Released";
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
  const timelineStages = application.stages.map((stage) => {
    const order = stage.stageOrder;
    return { order, stage, submission: stage.submissions[0], approval: stage.approvals[0] };
  });

  return (
    <main className="admin-workspace min-h-screen bg-slate-50">
      <div className="mx-auto max-w-6xl px-4 py-8">
        <header className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
          <div>
            <Link
              className="btn btn-secondary mb-4 inline-flex"
              href="/admin/applications"
            >
              ← Back to applications
            </Link>
            <p className="text-sm font-semibold uppercase tracking-wide text-slate-500">
              {application.applicationId}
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
              <StatusBadge status={stageOneStatus} />
              {application.deletedAt ? (
                <span className="rounded-full bg-red-100 px-3 py-1 text-xs font-bold text-red-700">
                  Deleted
                </span>
              ) : null}
            </div>
          </div>
          <div className="flex flex-col gap-2 text-sm text-slate-600 sm:items-end">
            <span>Signed in as {adminSession.email}</span>
            {application.candidateIdentityId && <Link className="font-semibold underline" href={`/hr/recruitment/${application.id}/exceptions`}>Application exceptions</Link>}
            <AdminLogoutButton />
          </div>
        </header>

        {actionBanner(resolvedSearchParams).map((message) => (
          <p
            className="card mt-4 border border-amber-200 bg-amber-50 p-4 text-sm"
            key={message}
          >
            {message}
          </p>
        ))}

        <section className="card mt-6 p-5">
          <h2 className="text-xl font-bold">Profile summary</h2>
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
        </section>

        <section className="card mt-6 p-5">
          <h2 className="text-xl font-bold">Stage timeline / progress</h2>
          <div className="mt-4 grid gap-3 md:grid-cols-4">
            {timelineStages.map(({ order, stage, submission, approval }) => (
              <div
                className={`rounded-2xl border p-4 ${application.currentStageOrder === order ? "border-blue-300 bg-blue-50" : "border-slate-200 bg-slate-50"}`}
                key={order}
              >
                <p className="text-sm font-bold text-slate-950">
                  Stage {order}
                </p>
                <p className="mt-1 text-sm text-slate-600">
                  {stage?.title ??
                    (order === 5 ? "Agreement / onboarding" : "Not built yet")}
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

        <section className="card mt-6 p-5">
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
              expectedSubmissionId={stageOneSubmission?.id ?? ''}
            />
          )}
        </section>

        <section className="card mt-6 p-5">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <h2 className="font-bold">Stage 2 identity verification</h2>
            <StatusBadge status={stageTwo?.status ?? "Locked"} />
          </div>
          {stageTwoSubmission ? (
            <div className="mt-4 space-y-5">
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
                  )}
                </div>
              </div>
            </div>
          ) : (
            <p className="mt-3 text-sm text-slate-600">
              No Stage 2 submission found.
            </p>
          )}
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
              expectedSubmissionId={stageTwoSubmission?.id ?? ''}
            />
          )}
        </section>

        {stageThree &&
        [
          "Locked",
          "Available",
          "In Progress",
          "Correction Requested",
          "Submitted",
          "Under Review",
          "Approved",
          "Rejected",
        ].includes(stageThree.status) ? (
          <section className="card mt-6 p-5">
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
            ) : !canManageScreening ? <p className="mt-3 text-sm">Read-only screening history.</p> : ["Approved", "Rejected"].includes(stageThree.status) ? (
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
              <form
                action={adminStage3InstructionAction}
                className="mt-5 space-y-5 rounded-2xl border border-slate-200 p-4"
              >
                <input
                  type="hidden"
                  name="applicationDbId"
                  value={application.id}
                />
                <div className="rounded-2xl bg-slate-50 p-4">
                  <h3 className="font-semibold">Screening setup</h3>
                  <div className="mt-3 grid gap-4 md:grid-cols-2">
                    <label className="text-sm font-semibold">
                      Screening type{" "}
                      <span className="text-red-600">(required)</span>
                      <select
                        className="input mt-1"
                        name="screeningType"
                        defaultValue={
                          stageThreeMetadata.screeningType ?? "Screening"
                        }
                      >
                        {stage3ScreeningTypes.map((type) => (
                          <option key={type}>{type}</option>
                        ))}
                      </select>
                    </label>
                    <label className="text-sm font-semibold">
                      Title <span className="text-red-600">(required)</span>
                      <input
                        className="input mt-1"
                        name="title"
                        defaultValue={stageThreeMetadata.title ?? ""}
                        required
                      />
                    </label>
                  </div>
                </div>
                <div className="rounded-2xl bg-slate-50 p-4">
                  <h3 className="font-semibold">Interview details</h3>
                  <div className="mt-3 grid gap-4 md:grid-cols-2">
                    <label className="text-sm font-semibold">
                      Interview mode{" "}
                      <span className="text-red-600">(required)</span>
                      <select
                        className="input mt-1"
                        name="interviewMode"
                        defaultValue={
                          stageThreeMetadata.interviewMode ?? "Not applicable"
                        }
                      >
                        {stage3InterviewModes.map((mode) => (
                          <option key={mode}>{mode}</option>
                        ))}
                      </select>
                    </label>
                    <label className="text-sm font-semibold">
                      Meeting link{" "}
                      <span className="text-slate-500">(optional)</span>
                      <input
                        className="input mt-1"
                        name="meetingLink"
                        placeholder="https://..."
                        defaultValue={stageThreeMetadata.meetingLink ?? ""}
                      />
                    </label>
                    <label className="text-sm font-semibold">
                      Location{" "}
                      <span className="text-slate-500">(optional)</span>
                      <input
                        className="input mt-1"
                        name="location"
                        defaultValue={stageThreeMetadata.location ?? ""}
                      />
                    </label>
                    <label className="text-sm font-semibold">
                      Scheduled date/time{" "}
                      <span className="text-slate-500">(optional)</span>
                      <input
                        className="input mt-1"
                        name="scheduledAt"
                        type="datetime-local"
                        defaultValue={stageThreeMetadata.scheduledAt ?? ""}
                      />
                    </label>
                  </div>
                </div>
                <div className="rounded-2xl bg-slate-50 p-4">
                  <h3 className="font-semibold">Assessment requirements</h3>
                  <div className="mt-3 grid gap-4 md:grid-cols-2">
                    <label className="text-sm font-semibold">
                      Deadline{" "}
                      <span className="text-slate-500">(optional)</span>
                      <input
                        className="input mt-1"
                        name="deadlineAt"
                        type="datetime-local"
                        defaultValue={stageThreeMetadata.deadlineAt ?? ""}
                      />
                    </label>
                    <label className="text-sm font-semibold">
                      Upload instructions / accepted file note{" "}
                      <span className="text-slate-500">(optional)</span>
                      <input
                        className="input mt-1"
                        name="allowedUploadNote"
                        defaultValue={
                          stageThreeMetadata.allowedUploadNote ?? ""
                        }
                      />
                    </label>
                  </div>
                  <div className="mt-4 flex flex-wrap gap-4 text-sm font-semibold">
                    <label className="flex gap-2">
                      <input
                        name="requiresCandidateResponse"
                        type="checkbox"
                        defaultChecked={
                          stageThreeMetadata.requiresCandidateResponse ?? true
                        }
                      />{" "}
                      Candidate response required
                    </label>
                    <label className="flex gap-2">
                      <input
                        name="requiresUpload"
                        type="checkbox"
                        defaultChecked={
                          stageThreeMetadata.requiresUpload ?? false
                        }
                      />{" "}
                      Assessment upload required
                    </label>
                  </div>
                </div>
                <div className="rounded-2xl bg-slate-50 p-4">
                  <h3 className="font-semibold">Candidate instructions</h3>
                  <label className="mt-3 block text-sm font-semibold">
                    Instructions{" "}
                    <span className="text-red-600">(required)</span>
                    <textarea
                      className="input mt-1 min-h-32"
                      name="instructions"
                      defaultValue={stageThreeMetadata.instructions ?? ""}
                      required
                    />
                  </label>
                </div>
                <div className="flex flex-col gap-3 rounded-2xl border border-brand/20 bg-brand/5 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-sm text-slate-700">
                    Release or update the Stage 3 workspace shown to the
                    candidate.
                  </p>
                  <button className="btn btn-primary">
                    Release/update Stage 3 instructions
                  </button>
                </div>
              </form>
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
                expectedSubmissionId={stageThreeSubmission?.id ?? ''}
              />
            )}
          </section>
        ) : null}

        {(stageFour &&
          [
            "Available",
            "In Progress",
            "Released",
            "Submitted",
            "Under Review",
            "Approved",
            "Completed",
          ].includes(stageFour.status)) ||
        offer ? (
          <section className="card mt-6 p-5">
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
                <p>Use the scoped versioned offer workspace to create, approve and issue a new offer.</p>
                <Link className="btn btn-secondary" href={`/hr/admin/applications/${application.id}`}>Open versioned offers</Link>
                {canWithdrawHistoricalOffer ? (
                  <form action={adminOfferAction}>
                    <input type="hidden" name="applicationDbId" value={application.id} />
                    <button className="btn btn-secondary" name="action" value="withdraw">Withdraw historical offer</button>
                  </form>
                ) : null}
              </div>
            )}
          </section>
        ) : null}

        {(stageFive && stageFive.status !== "Locked") || application.currentStageOrder >= 5 || offer?.status === "Accepted" || agreement ? (
          <section className="card mt-6 p-5">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between"><h2 className="font-bold">Stage 5 Agreement / onboarding · Employment Agreement + Role Schedule</h2><StatusBadge status={stageFive?.status ?? agreement?.status ?? "Locked"} /></div>
            {!offer || offer.status !== "Accepted" ? <p className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm font-semibold text-slate-700">Stage 5 release requires an accepted Stage 4 offer.</p> : null}
            {application.deletedAt ? <p className="mt-3 text-sm font-semibold text-red-700">Restore this application before taking Stage 5 actions.</p> : canManageAgreement && !["Approved","Rejected"].includes(stageFive?.status ?? "") ? (
              <form action={adminStage5AgreementAction} className="mt-5 space-y-4 rounded-2xl border border-slate-200 p-4">
                <input type="hidden" name="applicationDbId" value={application.id} />
                <input type="hidden" name="expectedAgreementRevision" value={agreement?.updatedAt.toISOString() ?? ''} />
                <div className="grid gap-4 md:grid-cols-2">
                  <input type="hidden" name="version" value={agreement?.version ?? 1} />
                  {[ ["title","Agreement title", agreement?.title ?? "Employment Agreement + Role Schedule"], ["roleOffered","Role offered", offer?.roleOffered ?? application.roleAppliedFor], ["departmentTeam","Department/team", roleSchedule.departmentTeam ?? ""], ["reportingManager","Reporting manager", roleSchedule.reportingManager ?? offer?.reportingManager ?? ""], ["workMode","Work mode", offer?.workMode ?? application.workModePreference ?? ""], ["compensationSalary","Compensation/salary", offer?.salary ?? ""], ["probationPeriod","Probation period", roleSchedule.probationPeriod ?? offer?.probationPeriod ?? ""], ["workingHours","Working hours / schedule", roleSchedule.workingHours ?? ""], ["agreementExpiryDate","Agreement expiry date", roleSchedule.agreementExpiryDate ?? ""] ].map(([name,label,value]) => <label className="text-sm font-semibold" key={String(name)}>{String(label)}<input className="input mt-1" name={String(name)} type={name === "agreementExpiryDate" ? "date" : "text"} defaultValue={String(value ?? "")} readOnly={["roleOffered","workMode","compensationSalary"].includes(String(name))} required={["title","roleOffered","workMode","compensationSalary","workingHours"].includes(String(name))} /></label>)}
                  <label className="text-sm font-semibold">Contractual employment start
                    <input type="hidden" name="startDate" value={governedOffer?.acceptedVersion?.startLocalDate ?? governedOffer?.acceptedVersion?.startDate.toISOString().slice(0,10) ?? ""} />
                    <span className="block text-sm">{governedOffer?.acceptedVersion ? formatEmploymentStart(governedOffer.acceptedVersion) : 'An accepted governed offer is required.'}</span>
                  </label>
                  <label className="text-sm font-semibold md:col-span-2">Duties and responsibilities<textarea className="input mt-1 min-h-24" name="dutiesAndResponsibilities" defaultValue={roleSchedule.dutiesAndResponsibilities ?? ""} required /></label>
                  <label className="text-sm font-semibold md:col-span-2">Confidentiality / data protection clause<textarea className="input mt-1 min-h-24" name="confidentialityAndDataProtection" defaultValue={roleSchedule.confidentialityAndDataProtection ?? ""} required /></label>
                  <label className="text-sm font-semibold md:col-span-2">Equipment / system access note<textarea className="input mt-1 min-h-24" name="equipmentAndSystemAccess" defaultValue={roleSchedule.equipmentAndSystemAccess ?? ""} required /></label>
                  <label className="text-sm font-semibold md:col-span-2">Special conditions<textarea className="input mt-1 min-h-24" name="specialConditions" defaultValue={roleSchedule.specialConditions ?? offer?.specialConditions ?? ""} /></label>
                  <label className="text-sm font-semibold md:col-span-2">Employment agreement text<textarea className="input mt-1 min-h-48" name="agreementText" defaultValue={agreement?.agreementText ?? ""} required /></label>
                </div>
                <div className="flex flex-wrap gap-2"><button className="btn btn-secondary" name="action" value="draft">Save Stage 5 draft</button><button className="btn btn-primary" name="action" value="release" disabled={offer?.status !== "Accepted"}>Release to candidate</button></div>
              </form>
            ) : <p className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm font-semibold text-slate-700">Stage 5 is {stageFive?.status}; agreement editing is closed.</p>}
            <div className="mt-5 grid gap-4 lg:grid-cols-2">
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><h3 className="font-semibold">Released agreement summary</h3><p className="mt-2 text-sm">{agreement ? `${agreement.title} · v${agreement.version} · ${agreement.status}` : "No agreement draft yet."}</p><p className="mt-1 text-xs text-slate-500">Released: {formatDateTime(agreement?.releasedAt)} · By: {agreement?.releasedByAdminEmail ?? "Not available"}</p></div>
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><h3 className="font-semibold">Candidate submission and signature</h3>{stageFiveSubmission ? <div className="mt-2 text-sm"><p>Submitted: {formatDateTime(stageFiveSubmission.submittedAt)}</p><p>Version: {stageFiveSubmission.version}</p><p>Signature: {stageFiveSignature?.confirmed ? "Confirmed" : "Missing"} · Signed: {formatDateTime(stageFiveSignature?.signedAt)}</p></div> : <p className="mt-2 text-sm text-slate-600">No Stage 5 submission found.</p>}</div>
            </div>
            <h3 className="mt-5 font-semibold">Stage 5 admin actions</h3>
            <StageActionForm action={adminStage5Action} applicationId={application.id} stage="Stage 5" expectedSubmissionId={stageFiveSubmission?.id ?? ''} />
          </section>
        ) : null}

        {(stageSix && stageSix.status !== "Locked") || application.currentStageOrder >= 6 ? (
          <section className="card mt-6 p-5">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between"><h2 className="font-bold">Stage 6 Onboarding Form</h2><StatusBadge status={stageSix?.status ?? "Locked"} /></div>
            <div className="mt-5 grid gap-4 lg:grid-cols-2">
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><h3 className="font-semibold">Submission summary</h3>{stageSixSubmission ? <div className="mt-3 grid gap-2 text-sm"><p><strong>Submitted:</strong> {formatDateTime(stageSixSubmission.submittedAt)}</p><p><strong>Version:</strong> {stageSixSubmission.version}</p><p><strong>Candidate:</strong> {formatField(stageSixPayload.fullLegalName)} · {formatField(stageSixPayload.email)}</p><p><strong>Start readiness:</strong> {formatField(stageSixPayload.confirmedStartDate)} · {formatField(stageSixPayload.workModeReadiness)}</p><p><strong>Next of kin:</strong> {formatField(stageSixPayload.nextOfKinName)} / {formatField(stageSixPayload.nextOfKinRelationship)}</p><p><strong>Emergency contact:</strong> {formatField(stageSixPayload.emergencyContactName)} / {formatField(stageSixPayload.emergencyContactPhone)}</p><p><strong>Bank:</strong> {formatField(stageSixPayload.bankName)} · Account {formatField(stageSixPayload.accountNumber ?? stageSixPayload.accountNumberMasked)}</p><p><strong>Tax ID:</strong> {formatField(stageSixPayload.taxIdentificationNumber ?? stageSixPayload.taxIdentificationNumberMasked)} · <strong>National ID:</strong> {formatField(stageSixPayload.nationalIdentificationNumber ?? stageSixPayload.nationalIdentificationNumberMasked)}</p><p><strong>Pension account:</strong> {formatField(stageSixPayload.pensionAccountNumber ?? stageSixPayload.pensionAccountNumberMasked)}</p></div> : <p className="mt-2 text-sm text-slate-600">No Stage 6 onboarding submission found.</p>}</div>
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
                ["Emergency contact address", stageSixPayload.emergencyContactAddress], ["Bank name", stageSixPayload.bankName],
                ["Account name", stageSixPayload.accountName], ["Account number", stageSixPayload.accountNumber ?? stageSixPayload.accountNumberMasked],
                ["Tax identification number", stageSixPayload.taxIdentificationNumber ?? stageSixPayload.taxIdentificationNumberMasked],
                ["Pension provider", stageSixPayload.pensionProvider],
                ["Pension account number", stageSixPayload.pensionAccountNumber ?? stageSixPayload.pensionAccountNumberMasked],
                ["National identification number", stageSixPayload.nationalIdentificationNumber ?? stageSixPayload.nationalIdentificationNumberMasked],
                ["Statutory contribution notes", stageSixPayload.statutoryContributionNotes],
              ]} />
            </div> : null}
            <div className="mt-5 rounded-2xl border border-slate-200 p-4"><h3 className="font-semibold">Onboarding documents</h3><div className="mt-3 grid gap-3 md:grid-cols-2">{stageSixDocumentsWithAvailability.length ? stageSixDocumentsWithAvailability.map(({ document, privateFileAvailable }) => document.uploadedDocument ? <article className="rounded-xl border border-slate-200 bg-slate-50 p-3" key={document.id}><p className="text-sm font-semibold">{document.uploadedDocument.kind}</p><p className="text-xs text-slate-600">{document.uploadedDocument.fileName} · {document.uploadedDocument.mimeType}</p><AdminDocumentActions url={`/api/admin/applications/${application.id}/uploads/${document.uploadedDocument.id}`} filename={document.uploadedDocument.fileName} previewable={privateFileAvailable && ["application/pdf","image/jpeg","image/png","image/webp"].includes(document.uploadedDocument.mimeType)} available={privateFileAvailable} /></article> : null) : <p className="text-sm text-slate-600">No Stage 6 documents uploaded.</p>}</div></div>
            <h3 className="mt-5 font-semibold">Stage 6 admin actions</h3>
            {application.deletedAt ? <p className="mt-3 text-sm font-semibold text-red-700">Restore this application before taking Stage 6 actions.</p> : <StageActionForm action={adminStage6Action} applicationId={application.id} stage="Stage 6" expectedSubmissionId={stageSixSubmission?.id ?? ''} />}
          </section>
        ) : null}


        {(stageSeven && stageSeven.status !== "Locked") || application.currentStageOrder >= 7 ? (
          <section className="mt-6 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between"><h2 className="font-bold">Stage 7 Policy, Privacy, and Access Acknowledgements</h2><StatusBadge status={stageSeven?.status ?? "Locked"} /></div>
            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><h3 className="font-semibold">Acknowledgement summary</h3>{stageSevenSubmission ? <div className="mt-3 grid gap-2 text-sm"><p><strong>Submitted:</strong> {formatDateTime(stageSevenSubmission.submittedAt)}</p><p><strong>Version:</strong> {stageSevenSubmission.version}</p><p className="whitespace-pre-wrap"><strong>Candidate note:</strong> {formatField(stageSevenPayload.candidateNote)}</p>{[["privacyAcknowledgement","Data privacy"],["policyAcknowledgement","Company policy"],["confidentialityAcknowledgement","Confidentiality"],["systemAccessAcknowledgement","System access/property"],["communicationAcknowledgement","Communication/conduct"],["finalDeclaration","Final declaration"],["finalHrApprovalUnderstanding","Stage 8 understanding"],["electronicSignatureConsent","E-signature consent"]].map(([key,label]) => <p key={key}><strong>{label}:</strong> {yesNo(Boolean(stageSevenSections[key]))}</p>)}</div> : <p className="mt-2 text-sm text-slate-600">No Stage 7 acknowledgement submission found.</p>}</div>
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><h3 className="font-semibold">Electronic signature</h3>{stageSevenSignature ? <div className="mt-2 space-y-1 text-sm"><p><strong>Typed name:</strong> {formatField(stageSevenSignature.typedName)}</p><p><strong>Confirmed:</strong> {yesNo(stageSevenSignature.confirmed)}</p><p><strong>Signed:</strong> {formatDateTime(stageSevenSignature.signedAt)}</p></div> : <p className="mt-2 text-sm text-slate-600">No Stage 7 signature found.</p>}</div>
            </div>
            {stageSeven?.approvals?.length ? <div className="mt-4 rounded-2xl border border-slate-200 p-4"><h3 className="font-semibold">Review history</h3><div className="mt-3 space-y-2 text-sm">{stageSeven.approvals.map((approval) => <p key={approval.id}><strong>{approval.action}</strong> by {approval.adminEmail} on {formatDateTime(approval.createdAt)}{approval.notes ? " · Notes recorded" : ""}</p>)}</div></div> : null}
            <h3 className="mt-5 font-semibold">Stage 7 admin actions</h3>
            {application.deletedAt ? <p className="mt-3 text-sm font-semibold text-red-700">Restore this application before taking Stage 7 actions.</p> : <StageActionForm action={adminStage7Action} applicationId={application.id} stage="Stage 7" expectedSubmissionId={stageSevenSubmission?.id ?? ''} />}
          </section>
        ) : null}

        {(stageEight && stageEight.status !== "Locked") || application.currentStageOrder >= 8 ? (
          <section className="mt-6 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between"><div><h2 className="font-bold">Stage 8 Final HR Approval</h2><p className="mt-1 text-sm text-slate-600">Controlled HR gate for employee-file readiness and final hiring completion.</p></div><StatusBadge status={stageEight?.status ?? "Locked"} /></div>
            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><h3 className="font-semibold">All-stage completion summary</h3><div className="mt-3 grid gap-2 text-sm">{[stageOne, stageTwo, stageThree, stageFour, stageFive, stageSix, stageSeven, stageEight].map((stage, idx) => <p key={idx}><strong>Stage {idx + 1}:</strong> {stage?.status ?? "Missing"}</p>)}<p><strong>Offer accepted:</strong> {yesNo(offer?.status === "Accepted")}</p><p><strong>Overall application status:</strong> {application.status}</p><p><strong>Current stage:</strong> {application.currentStageOrder}</p></div></div>
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><h3 className="font-semibold">Employee-file readiness record</h3>{stageEightSubmission ? <div className="mt-3 space-y-2 text-sm"><p><strong>Recorded:</strong> {formatDateTime(stageEightSubmission.submittedAt)}</p><p><strong>Checklist version:</strong> {formatField(stageEightPayload.checklistVersion)}</p><p className="whitespace-pre-wrap"><strong>Final HR notes:</strong> {formatField(stageEight.approvals?.[0]?.notes)}</p><p className="whitespace-pre-wrap"><strong>Candidate-facing note:</strong> {formatField(stageEightPayload.candidateFacingNote)}</p></div> : <p className="mt-2 text-sm text-slate-600">No final HR approval checklist has been recorded.</p>}</div>
            </div>
            {stageEight?.approvals?.length ? <div className="mt-4 rounded-2xl border border-slate-200 p-4"><h3 className="font-semibold">Stage 8 decision history</h3><div className="mt-3 space-y-2 text-sm">{stageEight.approvals.map((approval) => <p key={approval.id}><strong>{approval.action}</strong> by {approval.adminEmail} on {formatDateTime(approval.createdAt)}{approval.notes ? " · Private notes recorded" : ""}</p>)}</div></div> : null}
            <h3 className="mt-5 font-semibold">Stage 8 admin final decision</h3>
            {application.deletedAt ? <p className="mt-3 text-sm font-semibold text-red-700">Restore this application before taking Stage 8 actions.</p> : <Stage8FinalApprovalForm applicationId={application.id} expectedSubmissionId={stageEightSubmission?.id ?? ''} />}
          </section>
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
          {application.emails.length > 0 ? (
            application.emails.map((email: EmailNotification) => (
              <p key={email.id}>
                {formatDateTime(email.createdAt)} · {email.template} ·{" "}
                {email.status} · {email.toEmail}
              </p>
            ))
          ) : (
            <p>No email history found.</p>
          )}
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
      </div>
    </main>
  );
}
