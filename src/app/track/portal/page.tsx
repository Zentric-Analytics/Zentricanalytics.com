import { replacementStage } from "@/lib/hr/recruitment/replacement-stage";
import Link from "next/link";
import { redirect } from "next/navigation";
import { candidateSessionToken } from "@/lib/candidate-session";
import { PortalFeedback } from "./PortalFeedback";
import { PortalForm } from "./PortalForm";
import { PortalSubmitButton } from "./PortalSubmitButton";
import { isActionableStageStatus, isReviewStageStatus, isCompletedStageStatus, isRejectedStageStatus, isComplete, isCandidateActionable, isSelectable } from "@/lib/candidate-portal-state";
import { PortalHiringProcess } from "./PortalHiringProcess";
import { Stage2Form } from "./Stage2Form";
import { loadStage2Correction } from "@/lib/hr/recruitment/stage2-corrections";
import { isCurrentRecruitmentStage } from "@/lib/hr/recruitment/stage-review";
import formStyles from "./portal-forms.module.css";
import type { Prisma } from "@prisma/client";

import { PageShell } from "@/components/PageShell";
import { CandidateHeader, CandidateFooter } from "../../careers/CandidateLayout";
import { StatusBadge } from "@/components/StatusBadge";
import {
  parseStage3Metadata,
  isStage3InstructionResponse,
  stages as stageDefs,
  toStageStatus,
  parseStage5RoleSchedule,
} from "@/lib/hiring";
import { requestCandidateException, signOutCandidate, submitGovernedDocumentReplacement, submitHistoricalEligibilityEvidence, submitHistoricalIdentityEvidence, submitOfferDecision, submitStage3, submitStage5, submitStage6, submitStage7, submitStageOneCorrection, withdrawCandidateApplication } from "../actions";
import { prisma } from "@/lib/prisma";
import { sha256 } from "@/lib/security";
import { loadCandidateInterviews } from "@/lib/hr/recruitment/candidate-interviews";
import { CandidateInterviews } from "./CandidateInterviews";
import { candidateAssessmentSelect, assessmentResponse } from "@/lib/hr/recruitment/candidate-assessments";
import { AssessmentResponseForm } from "./AssessmentResponseForm";
import { readAgreementCorrection, readStageOneCorrection, stageOneCorrectionLabels } from "@/lib/hr/recruitment/candidate-corrections";
import { formatEmploymentStart } from "@/lib/hr/recruitment/employment-start";
import { currentStage2IdentityVerification } from "@/lib/hr/recruitment/stage2-identity";
import { OfferAmendmentCard } from "./OfferAmendmentCard";
import offerStyles from "./portal-offer.module.css";
import { APPLICATION_STATUSES, recruitmentTransitionMaps } from "@/lib/hr/recruitment/states";
import applicationStyles from "../../apply/application.module.css";
import styles from "./portal-layout.module.css";

type PortalApplication = Prisma.JobApplicationGetPayload<{
  include: {
    applicant: true;
    offer: true;
    employmentAgreement: true;
    documents: true;
    stages: {
      include: {
        submissions: {
          include: {
            signature: true;
          };
        };
      };
    };
  };
}>;

type PortalStage = PortalApplication["stages"][number];

function formatDate(value?: Date | null) {
  return value
    ? new Intl.DateTimeFormat("en", {
        month: "short",
        day: "numeric",
        year: "numeric",
      }).format(value)
    : "Not available";
}

export default async function Portal({
  searchParams,
}: {
  searchParams: Promise<{ session?: string; stage?: string; error?: string; success?: string }>;
}) {
  const { session: legacySession, stage: stageParam, error, success } = await searchParams;
  // Never render or propagate a bearer token from an old bookmarked URL.
  if (legacySession) redirect("/track/portal");
  const session = await candidateSessionToken();
  const access = session
    ? await prisma.applicationAccessCode.findFirst({
        where: {
          verifiedSessionTokenHash: sha256(session),
          sessionExpiresAt: { gt: new Date() },
          application: { deletedAt: null },
        },
        include: {
          application: {
            include: {
              applicant: true,
              offer: true,
              employmentAgreement: { include: { activeRevision: true } },
              documents: { select: {
                id: true, kind: true,
                applicantDocuments: { select: { submission: { select: { stageId: true } } } },
              } },
              stages: {
                orderBy: { stageOrder: "asc" },
                include: { submissions: { orderBy: { version: "desc" }, include: { signature: true } } },
              },
            },
          },
        },
      })
    : null;

  if (!access) {
    return (
      <div className={styles.shell} data-recruitment-layout="stage">
        <PageShell header={<CandidateHeader />} footer={<CandidateFooter>Candidate application · Secure tracking</CandidateFooter>}>
          <section className={styles.access}>
            <header className={applicationStyles.intro}>
              <p className={applicationStyles.stageLabel}>Candidate portal</p>
              <h1>Session expired</h1>
              <p className={applicationStyles.introText}>Your secure session has expired. Request a new passcode to continue.</p>
            </header>
            <div className={formStyles.section}>
              <h2 className={formStyles.heading}>Open your portal again</h2>
              <Link className="btn btn-primary" href="/track">Request passcode</Link>
            </div>
          </section>
        </PageShell>
      </div>
    );
  }

  const application = access.application;
  const withdrawn = application.status === "Withdrawn" || application.recruitmentStatus === "WITHDRAWN";
  const portalStages = stageDefs.map((definition) => {
    const stage = application.stages.find(
      (candidateStage: PortalStage) =>
        candidateStage.stageKey === definition.key,
    );
    const status = toStageStatus(stage?.status);

    return {
      ...definition,
      stage,
      status,
      isCurrent: definition.order === application.currentStageOrder,
    };
  });

  const completedStageCount = portalStages.filter((stage) =>
    isComplete(stage.status),
  ).length;
  const currentStage =
    portalStages.find((stage) => stage.isCurrent) ?? portalStages[0];
  const requestedStageOrder = Number(stageParam);
  const requestedStage = Number.isInteger(requestedStageOrder)
    ? portalStages.find((stage) => stage.order === requestedStageOrder)
    : undefined;
  const bestNextActionableStage = portalStages.find((stage) =>
    isCandidateActionable(stage.status),
  );
  const defaultSelectedStage =
    bestNextActionableStage ??
    (currentStage && isSelectable(currentStage.status)
      ? currentStage
      : portalStages[0]);
  const selectedStage =
    requestedStage && (isSelectable(requestedStage.status) || requestedStage.order === 8)
      ? requestedStage
      : defaultSelectedStage;
  const selectedStageStatus = selectedStage?.status ?? "Locked";
  const selectedStageIsLocked =
    !selectedStage || !isSelectable(selectedStage.status);
  const selectedStageIsActionable =
    isActionableStageStatus(selectedStageStatus);
  const selectedStageIsReview = isReviewStageStatus(selectedStageStatus);
  const selectedStageIsComplete = isCompletedStageStatus(selectedStageStatus);
  const selectedStageIsRejected = isRejectedStageStatus(selectedStageStatus);
  const candidateInterviews = selectedStage?.order === 3 && !selectedStageIsLocked
    ? await loadCandidateInterviews(prisma, application)
    : [];
  const candidateAssessments = selectedStage?.order === 3 && !selectedStageIsLocked && application.organizationId
    ? await prisma.hrAssessment.findMany({ where: { applicationId: application.id, organizationId: application.organizationId, awaitingStage3Release: false },
      select: candidateAssessmentSelect, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }) : [];
  const offer = application.offer;
  const agreement = application.employmentAgreement;
  const revision = agreement?.activeRevision;
  const roleSchedule = parseStage5RoleSchedule(revision?.roleSchedule ?? agreement?.roleSchedule);
  const stageTwoEditable = selectedStage?.order === 2 && selectedStageIsActionable &&
    isCurrentRecruitmentStage(application, 2) && portalStages[0]?.stage?.status === "Approved";
  const stageTwoCorrection = stageTwoEditable && selectedStageStatus === "Correction Requested" && selectedStage.stage
    ? await loadStage2Correction(prisma, application.id, selectedStage.stage.id) : null;
  const stageOne = portalStages[0]?.stage;
  const stageOneCorrection = readStageOneCorrection(stageOne?.metadata);
  const latestStageOne = stageOne?.submissions[0];
  const stageOnePayload = latestStageOne?.payload;
  const correctionValues = stageOnePayload && typeof stageOnePayload === 'object' && !Array.isArray(stageOnePayload) ? stageOnePayload : {};
  const agreementCorrection = readAgreementCorrection(portalStages[4]?.stage?.metadata);
  const stageEight = portalStages[7]?.stage;
  const stageEightDecision = selectedStage?.order === 8 && stageEight && ['Correction Requested', 'Rejected'].includes(stageEight.status)
    ? await prisma.stageApproval.findFirst({ where: { stageId: stageEight.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { candidateFacingNote: true, action: true } })
    : null;
  const stageEightNote = stageEightDecision && stageEightDecision.action === stageEight?.status
    ? stageEightDecision.candidateFacingNote : null;
  const offerExpired = Boolean(
    offer?.offerExpiryDate &&
    offer.offerExpiryDate.getTime() < Date.now() &&
    offer.status === "Released",
  );
  const stage3Metadata = parseStage3Metadata(portalStages[2]?.stage?.metadata);
  const preparingScreening = portalStages[2]?.status === "Available" && !stage3Metadata.releasedAt &&
    !candidateInterviews.length && !candidateAssessments.length;
  const selectedScreeningPending = selectedStage?.order === 3 && preparingScreening;
  const releasedStage3Instructions = stage3Metadata.releasedAt ? <>
    <div className={formStyles.screeningHeader}>
      <h3 className={`mt-2 text-lg font-bold text-ink ${formStyles.heading}`}>
        {stage3Metadata.title ?? "Screening instructions"}
      </h3>
      <p className="mt-1 text-sm text-slate-600">
        Screening type:{" "}
        {stage3Metadata.screeningType ?? "Screening"}
      </p>
    </div>
    <div className={`space-y-3 ${formStyles.screeningInstructions}`}>
      <p className="whitespace-pre-wrap">
        <strong>Candidate instructions:</strong>{" "}
        {stage3Metadata.instructions}
      </p>
      {stage3Metadata.interviewMode && stage3Metadata.interviewMode !== "Not applicable" && <p>
        <strong>Interview mode:</strong>{" "}{stage3Metadata.interviewMode}
      </p>}
      {stage3Metadata.meetingLink ? (
        <p>
          <strong>Meeting link:</strong>{" "}
          <a
            className="text-brand underline"
            href={stage3Metadata.meetingLink}
            target="_blank"
            rel="noreferrer"
          >
            {stage3Metadata.meetingLink}
          </a>
        </p>
      ) : null}
      {stage3Metadata.location ? (
        <p>
          <strong>Location:</strong> {stage3Metadata.location}
        </p>
      ) : null}
      {stage3Metadata.scheduledAt ? (
        <p>
          <strong>Scheduled date/time:</strong>{" "}
          {stage3Metadata.scheduledAt}
        </p>
      ) : null}
      {stage3Metadata.deadlineAt ? (
        <p>
          <strong>Deadline:</strong> {stage3Metadata.deadlineAt}
        </p>
      ) : null}
      {stage3Metadata.requiresUpload ? (
        <p>
          <strong>Upload instructions:</strong>{" "}
          {stage3Metadata.allowedUploadNote ||
            "Upload the requested assessment file before submitting."}
        </p>
      ) : null}
    </div>
  </> : null;
  const showOfferDecision = Boolean(
    offer &&
    offer.status === "Released" &&
    !offerExpired &&
    !withdrawn &&
    selectedStage?.order === 4,
  );
  const selectedSignature = selectedStage?.stage?.submissions[0]?.signature;
  const governedOffer = await prisma.hrRecruitmentOffer.findUnique({
    where: { applicationId: application.id },
    include: { activeVersion: true, acceptedVersion: true },
  });
  const governedHandover = await prisma.hrRecruitmentHandover.findFirst({
    where: { applicationId: application.id, organizationId: application.organizationId ?? undefined },
    include: { documentReviews: true, requirements: true },
  });
  const handoverDefinitions = governedHandover ? await prisma.hrRecruitmentRequirementDefinition.findMany({
    where: { organizationId: application.organizationId ?? undefined, key: { in: ["IDENTITY", "RIGHT_TO_WORK"] } },
  }) : [];
  const eligibilityRequirement = governedHandover?.requirements.find((row) => handoverDefinitions.find((definition) => definition.id === row.definitionId)?.key === "RIGHT_TO_WORK");
  const recoveryWindowOpen = [6, 7, 8].includes(application.currentStageOrder) && !withdrawn &&
    !["Hired", "Rejected", "Withdrawn"].includes(application.status) && !["HIRED", "REJECTED", "WITHDRAWN"].includes(application.recruitmentStatus ?? "");
  let stage2Identity: Awaited<ReturnType<typeof currentStage2IdentityVerification>> | null = null;
  let stage2IdentitySystemFailure = false;
  if (recoveryWindowOpen && application.organizationId) {
    try {
      stage2Identity = await prisma.$transaction((tx) => currentStage2IdentityVerification(tx,
        { organizationId: application.organizationId!, applicationId: application.id }, { checkAvailability: true }));
    } catch (error) {
      stage2IdentitySystemFailure = true;
      console.info("candidateIdentityStatusUnavailable", { errorName: error instanceof Error ? error.name : "UnknownError" });
    }
  }
  const needsIdentityRecovery = recoveryWindowOpen && Boolean(stage2Identity?.stageSubmissionId) && stage2Identity?.status !== "VERIFIED";
  const eligibilityExpired = Boolean(eligibilityRequirement?.status === "VERIFIED" && eligibilityRequirement.expiresAt && eligibilityRequirement.expiresAt <= new Date());
  const needsEligibilityRecovery = recoveryWindowOpen && Boolean(eligibilityRequirement) &&
    (eligibilityRequirement!.status !== "VERIFIED" || eligibilityExpired);
  const eligibilityEvidence = eligibilityRequirement?.evidence && typeof eligibilityRequirement.evidence === "object" && !Array.isArray(eligibilityRequirement.evidence)
    ? eligibilityRequirement.evidence as Record<string, unknown> : {};
  const candidateEligibilityInstructions = typeof eligibilityEvidence.candidateInstructions === "string" && eligibilityEvidence.candidateInstructions.trim()
    ? eligibilityEvidence.candidateInstructions : "HR has not provided case-specific instructions yet. Contact the hiring team before submitting a document.";
  const identityStatusLabel: Record<string, string> = {
    VERIFIED: "Verified against the current Stage 2 document",
    NOT_VERIFIED: "HR recorded that the document did not verify identity",
    NOT_REVIEWED: "Awaiting authorized HR identity review",
    STALE: "The prior decision no longer matches the current document",
    EXPIRED: "The identity verification has expired",
    UNAVAILABLE: "The exact current document is unavailable for verification",
  };
  const replacementRequests = (governedHandover?.documentReviews ?? []).flatMap(review => {
    if (withdrawn || review.status !== "REPLACEMENT_REQUESTED") return [];
    const document = application.documents.find(item => item.id === review.uploadedDocumentId);
    if (!document) return [];
    const owner = replacementStage(document);
    const order = owner.id
      ? application.stages.find(stage => stage.id === owner.id)?.stageOrder
      : owner.stageOrder;
    return [{ review, document, order }];
  });
  const selectedRequests = selectedStageIsLocked ? [] : replacementRequests.filter(request => request.order === selectedStage?.order);
  const governedLifecycleActive = Boolean(governedOffer?.activeVersion && ["ISSUED", "DECLINED"].includes(governedOffer.status));
  const withdrawalStatus = APPLICATION_STATUSES.find(status => status === application.recruitmentStatus);
  const canWithdraw = Boolean(!withdrawn && application.vacancyId && application.organizationId && withdrawalStatus &&
    recruitmentTransitionMaps.application[withdrawalStatus].includes('WITHDRAWN') && governedOffer?.status !== 'ACCEPTED' &&
    offer?.status !== 'Accepted' && !['Hired', 'Rejected', 'Agreement Pending', 'Onboarding Pending'].includes(application.status));
  const exceptionKind = application.candidateIdentityId && (withdrawn || application.recruitmentStatus === 'REJECTED')
    ? 'APPEAL' : application.candidateIdentityId && application.recruitmentStatus === 'OFFER_ACCEPTED' &&
      governedOffer?.acceptedVersionId ? 'CONTRACT_WITHDRAWAL_REVIEW' : null;
  const exception = exceptionKind ? await prisma.hrRecruitmentException.findFirst({ where: {
    applicationId: application.id, organizationId: application.organizationId ?? '', kind: exceptionKind,
    ...(exceptionKind === 'CONTRACT_WITHDRAWAL_REVIEW' ? { status: 'HELD_FOR_CONTRACT_REVIEW' } : { requestedCaseVersion: application.version }),
  }, select: { status: true } }) : null;
  const governedLifecycleStep = withdrawn ? "Application withdrawn" : governedOffer?.status === "ISSUED"
    ? "Offer awaiting your decision" : "Offer declined";
  const offerStage = stageDefs[3];
  const editingOnboarding = selectedStage?.order === 6 && selectedStageIsActionable;
  const showEligibilityUpload = (
    eligibilityRequirement?.status === "PENDING_SUBMISSION" ||
    eligibilityRequirement?.status === "REJECTED" || eligibilityExpired
  );
  const amendment = !withdrawn && application.status !== "Hired" && application.organizationId && governedOffer?.acceptedVersionId
    ? await OfferAmendmentCard({ organizationId: application.organizationId, applicationId: application.id,
        offerId: governedOffer.id, acceptedVersionId: governedOffer.acceptedVersionId })
    : null;
  const progressStages = portalStages.map(stage => ({
    ...stage,
    preparing: stage.order === 3 && preparingScreening,
    attention: replacementRequests.some(request => request.order === stage.order && !request.review.replacedById) ||
      (stage.order === 2 && (needsIdentityRecovery || stage2IdentitySystemFailure)) ||
      (stage.order === 4 && Boolean(amendment)) ||
      (stage.order === 6 && recoveryWindowOpen && showEligibilityUpload && stage.order !== application.currentStageOrder),
  }));
  const offerDetails =
    governedOffer?.activeVersion && ["ISSUED", "ACCEPTED", "DECLINED"].includes(governedOffer.status) ? <section className={`${offerStyles.governed}`} aria-labelledby="governed-offer-title">
      <p className={`text-xs font-bold uppercase tracking-widest text-accent ${offerStyles.offerVersion}`}>Governed employment offer · exact version {governedOffer.activeVersion.version}</p>
      {governedOffer.activeVersion.departmentNameSnapshot || governedOffer.activeVersion.jobPositionNameSnapshot ? <p className="mt-2 text-sm font-semibold">{governedOffer.activeVersion.departmentNameSnapshot ?? "Department not specified"} · {governedOffer.activeVersion.jobPositionNameSnapshot ?? governedOffer.activeVersion.positionTitle}</p> : null}
      <h2 id="governed-offer-title" className={`mt-2 text-2xl font-bold ${offerStyles.roleTitle}`}>{governedOffer.activeVersion.positionTitle}</h2>
      <div className={`mt-4 grid gap-3 text-sm sm:grid-cols-2 ${offerStyles.facts}`}>
        <p><strong>Compensation:</strong> {governedOffer.activeVersion.currency} {governedOffer.activeVersion.salary.toString()} {governedOffer.activeVersion.payFrequency}</p>
        {governedOffer.activeVersion.employerName && <p><strong>Employer:</strong> {governedOffer.activeVersion.employerName}</p>}
        {governedOffer.activeVersion.location && <p><strong>Workplace:</strong> {governedOffer.activeVersion.location}</p>}
        <p><strong>Employment start:</strong> {formatEmploymentStart(governedOffer.activeVersion)}</p>
        <p><strong>Work arrangement:</strong> {governedOffer.activeVersion.workMode}</p>
        <p><strong>Expires:</strong> {formatDate(governedOffer.activeVersion.expiresAt)}</p>
      </div>
      <div className={`mt-4 whitespace-pre-wrap ${offerStyles.terms}`}>{String((governedOffer.activeVersion.terms as { text?: string } | null)?.text ?? "Review the employment terms supplied by HR.")}</div>
      {governedOffer.status === "ISSUED" && !withdrawn ? <PortalForm stage="stage4" action={submitOfferDecision} className={`mt-4 space-y-3 ${offerStyles.decision}`}>

        <input type="hidden" name="offerVersionId" value={governedOffer.activeVersion.id} />
        <label className={offerStyles.noteLabel} htmlFor="governed-offer-note">Optional decision note</label>
        <textarea className="input" id="governed-offer-note" name="candidateDecisionNote" placeholder="Optional decision note" aria-label="Optional decision note" />
        <label className={`flex gap-2 text-sm font-semibold ${offerStyles.confirmation}`}><input name="confirmation" type="checkbox" required /> <span>I confirm this decision applies to exact offer version {governedOffer.activeVersion.version}.<span aria-hidden="true" className={offerStyles.requiredMark}>*</span></span></label>
        <div className={`flex gap-3 ${offerStyles.actions}`}><PortalSubmitButton className="btn btn-primary" name="decision" value="accept">Accept exact offer</PortalSubmitButton><PortalSubmitButton className="btn btn-secondary" name="decision" value="decline">Decline offer</PortalSubmitButton></div>
      </PortalForm> : <p className={`${offerStyles.status}`}>{governedOffer.status === "ACCEPTED" ? "This exact offer version has been accepted." : withdrawn ? "This application has been withdrawn." : "This offer has been declined."}</p>}
    </section> : null;


  return (
    <div className={styles.shell} data-recruitment-layout="stage">
      <PageShell
        header={<CandidateHeader />}
        footer={<CandidateFooter>Candidate application · {governedLifecycleActive ? offerStage.title : selectedStage?.title}</CandidateFooter>}
      >
        <section className={styles.portal}>
        <h1 className="sr-only">Track your application</h1>
        <PortalFeedback error={error} success={success} stage={governedLifecycleActive ? offerStage.order : selectedStage?.order} />
        <form action={signOutCandidate} className={`mb-4 flex justify-end ${styles.signOut}`}><PortalSubmitButton className="btn btn-secondary">Sign out</PortalSubmitButton></form>
        {canWithdraw && <details className={`mb-5 ${styles.accountAction}`}><summary className="cursor-pointer text-sm font-semibold">Withdraw my application</summary>
          <PortalForm action={withdrawCandidateApplication} className="mt-3 space-y-3">
            <input type="hidden" name="expectedVersion" value={application.version} />
            <label className="flex gap-2"><input type="checkbox" name="confirmation" required /> I confirm I want to withdraw this application.</label>
            <PortalSubmitButton className="btn btn-secondary">Confirm withdrawal</PortalSubmitButton>
          </PortalForm>
        </details>}
        {!canWithdraw && exceptionKind && (exceptionKind === "APPEAL" || selectedStage?.order === 4) && <section className={`mb-5 space-y-3 ${styles.accountAction}`}>
          <h2 className="text-base font-semibold">{exceptionKind === 'APPEAL' ? 'Request review of this decision' : 'Request contract withdrawal review'}</h2>
          {exception ? <p>{exceptionKind === 'CONTRACT_WITHDRAWAL_REVIEW'
            ? 'Your request is on hold for formal review. The accepted terms in your record remain unchanged.'
            : exception.status === 'HELD_FOR_POLICY' ? 'Your request is on hold while recruitment confirms the applicable policy.' : 'Your review request is recorded.'}</p> :
            <PortalForm action={requestCandidateException} className="space-y-2">
              <input type="hidden" name="kind" value={exceptionKind} />
              <input type="hidden" name="expectedVersion" value={application.version} />
              <p>{exceptionKind === 'APPEAL'
                ? 'Recruitment will check whether the decision can be reviewed under an approved policy.'
                : 'This requests formal review of your accepted terms.'}</p>
              <PortalSubmitButton className="btn btn-secondary">Submit review request</PortalSubmitButton>
            </PortalForm>}
        </section>}
        {governedLifecycleActive && <div className={styles.governedWorkspace}>
          <PortalHiringProcess portalStages={portalStages} selectedStageOrder={offerStage.order} readOnly />
          <div className={styles.governedContent}>
            <header className={styles.governedIntro}>
              <p className={applicationStyles.stageLabel}>Stage {offerStage.order} of {stageDefs.length}</p>
              <h2 className={styles.stageTitle}>{offerStage.title}</h2>
              {governedOffer?.status === "ISSUED" && !withdrawn && <p className={`${applicationStyles.introText} ${styles.stageDescription}`}>{offerStage.applicantAction}</p>}
              <p className={`${applicationStyles.requiredNote} ${styles.requiredNote}`}><span aria-hidden="true">*</span> Required fields</p>
            </header>
            {offerDetails}
            <section className={`${styles.governedOverview}`} aria-labelledby="governed-lifecycle-title">
              <p className={`text-xs font-bold uppercase tracking-widest text-accent ${styles.referenceLabel}`}>Application ID</p>
              <h2 id="governed-lifecycle-title" className={`mt-2 break-all text-2xl font-bold tracking-tight text-ink sm:text-3xl ${styles.referenceNumber}`}>{application.applicationId}</h2>
              <p className="mt-2 text-sm text-slate-600">{application.applicant.fullName} · {application.roleAppliedFor}</p>
              <div className={styles.governedStatus}>
                <p className="text-xs font-bold uppercase tracking-widest text-slate-500">Governed lifecycle status</p>
                <p className="mt-2 text-base font-bold text-ink">{governedLifecycleStep}</p>
                <p className="mt-2 text-sm text-slate-600">The governed recruitment record above is authoritative. Your offer decision is shown here.</p>
              </div>
            </section>
          </div>
        </div>}
        {!governedLifecycleActive && <div className={`${styles.workspace}`}>
          <PortalHiringProcess portalStages={progressStages} selectedStageOrder={selectedStage?.order} />
          <section
            className={`${styles.overview}`}
            aria-labelledby="portal-overview-title"
          >
            <div className={`${styles.reference}`}>
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <p className={`text-base font-bold uppercase tracking-[0.18em] text-accent ${styles.referenceLabel}`}>
                    Application ID
                  </p>
                  <h2
                    id="portal-overview-title"
                    className={`mt-2 break-all text-2xl font-bold tracking-tight text-ink sm:text-3xl ${styles.referenceNumber}`}
                  >
                    {application.applicationId}
                  </h2>
                  <p className="mt-2 text-sm text-slate-600">
                    {application.applicant.fullName} ·{" "}
                    {application.roleAppliedFor}
                  </p>
                </div>
                {(withdrawn || selectedStage?.isCurrent) && <StatusBadge status={withdrawn ? 'Withdrawn' : application.status} />}
              </div>
            </div>

            <div className={`${styles.overviewFacts}`}>
              <div>
                <p className="text-xs font-bold uppercase tracking-widest text-slate-500">
                  Viewing
                </p>
                <p className="mt-2 text-base font-bold text-ink">
                  {selectedStage?.title ?? "Not available"}
                </p>
              </div>
              <div>
                <p className="text-xs font-bold uppercase tracking-widest text-slate-500">
                  Application progress
                </p>
                <p className="mt-2 text-base font-bold text-ink">
                  {completedStageCount} of {stageDefs.length} completed
                </p>
              </div>
              <div>
                <p className="text-xs font-bold uppercase tracking-widest text-slate-500">
                  Stage signature
                </p>
                <p className="mt-2 text-base font-bold text-ink">
                  {formatDate(selectedSignature?.signedAt)}
                </p>
              </div>
            </div>

          </section>


          <section
            className={`${styles.stagePanel}`}
            aria-labelledby="selected-stage-title"
          >
            <div className={`flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between ${styles.stageIntro}`}>
              <div>
                <p className={applicationStyles.stageLabel}>Stage {selectedStage?.order} of {stageDefs.length}</p>
                <h2
                  id="selected-stage-title"
                  tabIndex={-1}
                  className={`mt-2 text-2xl font-bold tracking-tight text-ink ${styles.stageTitle}`}
                >
                  {selectedStage?.title ??
                    currentStage?.title ??
                    "Application stage"}
                </h2>
                {!withdrawn && selectedStageIsActionable && !selectedScreeningPending && !(selectedStage?.order === 4 && governedOffer?.status === "ACCEPTED") && <>
                  <p className={`${applicationStyles.introText} ${styles.stageDescription}`}>{selectedStage?.applicantAction}</p>
                  <p className={`${applicationStyles.requiredNote} ${styles.requiredNote}`}><span aria-hidden="true">*</span> Required fields</p>
                </>}
              </div>
              <StatusBadge status={selectedScreeningPending ? "Preparing" : selectedStageStatus} />
            </div>

            {selectedRequests.length ? <section className={formStyles.section} aria-labelledby="replacement-title">
              <h3 id="replacement-title" className={formStyles.heading}>Document replacement requested</h3>
              <p className="mt-2 text-sm text-slate-600">Upload a new private version for each requested document. Earlier versions remain preserved for audit history.</p>
              <div className="mt-4 space-y-4">{selectedRequests.map(({review, document}) => {
                return <article className={formStyles.record} key={review.id}><strong>{document.kind}</strong><p className="mt-1 text-sm text-slate-600">{review.reason ?? "HR requested a replacement."}</p>{review.replacedById ? <p className="mt-3 font-semibold text-emerald-700">Replacement submitted and awaiting exact-version review.</p> : <PortalForm action={submitGovernedDocumentReplacement} className="mt-3 space-y-3"><input type="hidden" name="reviewId" value={review.id} /><input className="input" name="replacementFile" type="file" required /><PortalSubmitButton className="btn btn-primary">Submit private replacement</PortalSubmitButton></PortalForm>}</article>;
              })}</div>
            </section> : null}
            {!selectedStageIsLocked && selectedStage?.order === 4 && amendment}
            {recoveryWindowOpen && selectedStage?.order === 2 && (
                <article className="border-l-2 pl-4"><h3 className="font-semibold">Identity verification · {stage2IdentitySystemFailure ? "Could not check current evidence status" : identityStatusLabel[stage2Identity?.status ?? "NOT_REVIEWED"]}</h3>
                  {stage2IdentitySystemFailure ? <p className="mt-2 text-sm text-amber-800">The service could not check the current file and storage version. Contact HR to review the record; do not upload another copy until availability is restored.</p> : needsIdentityRecovery ? <PortalForm action={submitHistoricalIdentityEvidence} className="mt-3 space-y-3"><p className="text-sm text-slate-600">Upload a current government identity document for an authorized HR reviewer to inspect in Stage 2. Uploading does not verify identity or change your completed stages.</p><label className="block text-sm font-semibold">Current primary identity document<input className="input mt-1" name="identityDocument" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" required /></label><PortalSubmitButton className="btn btn-primary">Submit identity document for HR review</PortalSubmitButton></PortalForm> : stage2Identity?.status === "VERIFIED" ? <p className="mt-2 text-sm text-slate-600">Your current Stage 2 verification is valid.</p> : <p className="mt-2 text-sm text-amber-800">The existing Stage 2 submission is not available for self-service correction. Contact HR to reconcile the record.</p>}
                </article>
            )}
            {recoveryWindowOpen && selectedStage?.order === 6 && (
                !editingOnboarding && (eligibilityRequirement ? <article className="border-l-2 pl-4"><h3 className="font-semibold">Employment eligibility · {eligibilityExpired ? "Verification expired" : eligibilityRequirement.status === "VERIFIED" ? "Verified" : eligibilityRequirement.status === "SUBMITTED" ? "Submitted and awaiting HR review" : eligibilityRequirement.status === "UNDER_REVIEW" ? "Under HR review" : eligibilityRequirement.status === "REJECTED" ? "HR requested correction" : eligibilityRequirement.status === "PENDING_SUBMISSION" ? "Evidence requested" : "Not yet verified"}</h3>
                  {needsEligibilityRecovery ? <><p className="mt-2 whitespace-pre-wrap text-sm text-slate-600">{candidateEligibilityInstructions}</p><p className="mt-2 text-sm text-slate-600">Use the evidence requested by HR. Identity documents or nationality alone do not establish employment eligibility. If HR has not given case-specific instructions, contact the hiring team first.</p>
                    {showEligibilityUpload ? <PortalForm action={submitHistoricalEligibilityEvidence} className="mt-3 space-y-3"><label className="block text-sm font-semibold">Employment eligibility evidence<input className="input mt-1" name="eligibilityDocument" type="file" accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.webp" required /></label><PortalSubmitButton className="btn btn-primary">Submit evidence for HR review</PortalSubmitButton></PortalForm> : <p className="mt-2 text-sm font-semibold text-amber-800">Wait for HR review or a specific correction request before uploading another version.</p>}</> : <p className="mt-2 text-sm text-slate-600">This verification remains current through {eligibilityRequirement.expiresAt?.toLocaleDateString() ?? "no recorded expiry"}.</p>}
                </article> : <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm">Employment eligibility review is not configured for this application yet. Contact HR; no legal or jurisdiction-specific requirement is inferred by the portal.</p>)
            )}

            {withdrawn ? <p className={`${offerStyles.status}`}>This application has been withdrawn. You can view its history.</p> : selectedStage?.order === 1 ? (
              selectedStageStatus === "Correction Requested" && stageOneCorrection && latestStageOne?.id === stageOneCorrection.submissionId ? (
                <PortalForm stage="stage1Correction" action={submitStageOneCorrection} className={`${formStyles.form} ${formStyles.controls}`}>
                  <input type="hidden" name="expectedSubmissionId" value={stageOneCorrection.submissionId} />
                  <p className={`whitespace-pre-wrap ${offerStyles.status} ${offerStyles.attention}`}>{stageOneCorrection.instructions}</p>
                  {stageOneCorrection.fields.map(field => <label className="block text-sm font-semibold" key={field}>
                    {stageOneCorrectionLabels[field]}
                    {field === 'cv' ? <input className="input mt-1" type="file" name={field} required />
                      : field === 'portfolioUrl' ? <input className="input mt-1" type="url" name={field} defaultValue={String(correctionValues[field] ?? '')} />
                      : <textarea className="input mt-1" name={field} defaultValue={String(correctionValues[field] ?? '')} required />}
                  </label>)}
                  <label className="block text-sm font-semibold">Type your legal name as an electronic signature<input className="input mt-1" name="signatureName" required /></label>
                  <label className="flex gap-2 text-sm"><input type="checkbox" name="signatureConsent" required /> I confirm these corrections and consent to sign electronically.</label>
                  <PortalSubmitButton className="btn btn-primary">Submit corrections</PortalSubmitButton>
                </PortalForm>
              ) : selectedStageStatus === "Correction Requested" ? (
                <p className={`${offerStyles.status}`}>Contact the hiring team for current correction instructions.</p>
              ) : selectedStageIsReview ? (
                <p className={`${offerStyles.status} ${offerStyles.attention}`}>
                  Your initial application is under review. The next step will
                  appear here after admin approval.
                </p>
              ) : selectedStageIsComplete ? (
                <p className={`${offerStyles.status} ${offerStyles.complete}`}>
                  Initial application completed. Select the next available stage
                  to continue.
                </p>
              ) : selectedStageIsRejected ? (
                <p className={offerStyles.declined}>Your initial application was not approved.</p>
              ) : selectedStageIsLocked ? (
                <p className={`${offerStyles.status}`}>
                  Stage 1 is not available yet.
                </p>
              ) : (
                <p className={`${offerStyles.status}`}>
                  Complete your initial application from the application page.
                </p>
              )
            ) : selectedStage?.order === 2 ? (
              selectedStageIsLocked ? (
                <p className={`${offerStyles.status}`}>
                  Stage 2 unlocks after Stage 1 approval.
                </p>
              ) : stageTwoEditable && (selectedStageStatus !== "Correction Requested" || stageTwoCorrection) ? (
                <Stage2Form key={stageTwoCorrection?.view.submissionId ?? "initial"}
                  email={application.applicant.email} correction={stageTwoCorrection?.view} />
              ) : selectedStageStatus === "Correction Requested" ? (
                <p className={`${offerStyles.status}`}>Contact the recruitment team to review the current correction request.</p>
              ) : selectedStageIsReview ? (
                <p className={`${offerStyles.status} ${offerStyles.attention}`}>
                  Stage 2 submitted and under review.
                </p>
              ) : (
                <p className={`${offerStyles.status}`}>
                  Stage 2 is {selectedStageStatus}.
                </p>
              )
            ) : selectedStage?.order === 3 ? (
              <>
              <CandidateInterviews interviews={candidateInterviews} />
              {candidateAssessments.length > 0 && <section aria-label="Your assessments" className={`mt-6 space-y-4 ${formStyles.section} ${formStyles.recordSection}`}>
                <h3 className={`text-lg font-bold ${formStyles.heading}`}>Your assessments</h3>
                {candidateAssessments.map(assessment => {
                  const response = portalStages[2]?.stage?.submissions.map(item => assessmentResponse(item.payload, assessment.id)).find(Boolean);
                  const open = ['PENDING', 'IN_PROGRESS'].includes(assessment.status) && application.currentStageOrder === 3 &&
                    !selectedStageIsComplete && !selectedStageIsRejected;
                  const overdue = Boolean(assessment.dueAt && assessment.dueAt.getTime() < Date.now());
                  return <article className={`text-sm space-y-3 ${formStyles.record}`} key={assessment.id}>
                    <h4 className="font-bold">{assessment.assessmentType}</h4>
                    <p>Status: {assessment.status.replaceAll('_', ' ')}</p>
                    <p className="whitespace-pre-wrap">{assessment.instructions}</p>
                    <p>Deadline: {assessment.dueAt ? `${assessment.dueAt.toUTCString()}` : 'No deadline set'}</p>
                    {response ? <><p>Your response has been submitted for review.</p><p className="whitespace-pre-wrap">{response}</p></>
                      : open && !overdue ? <AssessmentResponseForm assessmentId={assessment.id} version={assessment.version} />
                      : overdue && open ? <p>The deadline has passed. Contact the hiring team.</p> : <p>This assessment is closed for responses.</p>}
                  </article>;
                })}
              </section>}
              {
              selectedStageIsLocked ? (
                <p className={`${offerStyles.status}`}>
                  Stage 3 unlocks after Stage 2 approval.
                </p>
              ) : stage3Metadata.releasedAt && (selectedStageIsActionable ||
                (selectedStageIsReview && application.currentStageOrder === 3 &&
                  !portalStages[2]?.stage?.submissions.some(item => isStage3InstructionResponse(item.payload)))) ? (
                <PortalForm
                  stage="stage3" action={submitStage3}
                  className={`${formStyles.form} ${formStyles.controls}`}
                >

                  {releasedStage3Instructions}
                  <h3 className={`${formStyles.heading} ${formStyles.declarationHeading}`}>Your response</h3>
                  <label className="block text-sm font-semibold">
                    Availability / confirmation{" "}
                    {stage3Metadata.requiresCandidateResponse ? (
                      <span className="text-red-600">(required)</span>
                    ) : (
                      <span className="text-slate-500">(optional)</span>
                    )}
                    <input
                      className="input mt-1"
                      name="availability"
                      required={Boolean(
                        stage3Metadata.requiresCandidateResponse,
                      )}
                    />
                  </label>
                  <label className="block text-sm font-semibold">
                    Response message{" "}
                    <span className="text-slate-500">(optional)</span>
                    <textarea
                      className="input mt-1 min-h-28"
                      name="responseMessage"
                    />
                  </label>
                  {stage3Metadata.requiresUpload ? (
                    <label className="block text-sm font-semibold">
                      Assessment upload{" "}
                      <span className="text-red-600">(required)</span>
                      <input
                        className="input mt-1"
                        name="assessmentFile"
                        type="file"
                        required
                      />
                    </label>
                  ) : null}
                  <label className="flex gap-2 text-sm font-semibold">
                    <input
                      name="declarationAccuracy"
                      type="checkbox"
                      required
                    />{" "}
                    I declare this response is accurate.
                  </label>
                  <PortalSubmitButton className="btn btn-primary" type="submit">
                    Submit Stage 3
                  </PortalSubmitButton>
                </PortalForm>
              ) : selectedStageIsActionable ? (
                <p className={`${offerStyles.status}`}>
                  {candidateInterviews.length || candidateAssessments.length
                    ? "Your screening activities are shown above. Any additional instructions will appear here when released."
                    : "Your screening information is being prepared. Screening details will be shared here when they are ready. No action is needed yet."}
                </p>
              ) : selectedStageIsReview ? (
                <>
                  {releasedStage3Instructions && <div className="mt-5 space-y-3">{releasedStage3Instructions}</div>}
                  <p className={`${offerStyles.status} ${offerStyles.attention}`}>
                    Stage 3 submitted and under review.
                  </p>
                </>
              ) : selectedStageIsComplete ? (
                <p className={`${offerStyles.status} ${offerStyles.complete}`}>
                  Stage 3 is complete and approved.
                </p>
              ) : selectedStageIsRejected ? (
                <p className={`${offerStyles.status} ${offerStyles.declined}`}>
                  Stage 3 was rejected.
                </p>
              ) : (
                <p className={`${offerStyles.status}`}>
                  Stage 3 is locked.
                </p>
              )
              }
              </>
            ) : selectedStage?.order === 4 ? (
              selectedStageIsLocked ? (
                <p className={`${offerStyles.status}`}>
                  Offer stage unlocks after screening approval.
                </p>
              ) : governedOffer?.status === "ACCEPTED" && offerDetails ? (
                offerDetails
              ) : offer?.status === "Accepted" ? (
                <p className={`${offerStyles.status} ${offerStyles.complete}`}>
                  Offer accepted.
                </p>
              ) : offer?.status === "Declined" ? (
                <p className={`${offerStyles.status} ${offerStyles.declined}`}>
                  Offer declined.
                </p>
              ) : offer?.status === "Withdrawn" ||
                offer?.status === "Expired" ||
                offerExpired ? (
                <p className={`${offerStyles.status}`}>
                  This offer is closed and no decision can be submitted.
                </p>
              ) : showOfferDecision ? (
                <div className={`${offerStyles.historicalOffer}`}>
                  <div className={offerStyles.details}>
                    <h3 className={`text-lg font-bold text-ink ${offerStyles.heading}`}>
                      Offer details
                    </h3>
                    <div className={`mt-3 space-y-2 text-sm leading-6 text-slate-700 ${offerStyles.facts}`}>
                      <p>
                        <strong>Role offered:</strong> {offer?.roleOffered}
                      </p>
                      <p>
                        <strong>Salary/compensation:</strong> {offer?.salary}
                      </p>
                      <p>
                        <strong>Start date:</strong>{" "}
                        {governedOffer?.acceptedVersion ? formatEmploymentStart(governedOffer.acceptedVersion) : offer ? formatEmploymentStart(offer) : 'Not available'}
                      </p>
                      <p>
                        <strong>Work mode:</strong> {offer?.workMode}
                      </p>
                      <p>
                        <strong>Reporting manager:</strong>{" "}
                        {offer?.reportingManager ?? "Not available"}
                      </p>
                      <p>
                        <strong>Probation period:</strong>{" "}
                        {offer?.probationPeriod ?? "Not available"}
                      </p>
                      <p>
                        <strong>Offer expiry:</strong>{" "}
                        {formatDate(offer?.offerExpiryDate)}
                      </p>
                      {offer?.specialConditions ? (
                        <p className={`whitespace-pre-wrap ${offerStyles.terms}`}>
                          <strong>Special conditions:</strong>{" "}
                          {offer.specialConditions}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  <PortalForm
                    stage="stage4" action={submitOfferDecision}
                    className={`space-y-4 ${offerStyles.decision}`}
                  >

                    <h3 className={`font-bold text-ink ${offerStyles.heading}`}>Your decision</h3>
                    <label className="block text-sm font-semibold">
                      Optional decision note
                      <textarea
                        className="input mt-1 min-h-24"
                        name="candidateDecisionNote"
                      />
                    </label>
                    <label className={`flex gap-2 text-sm font-semibold ${offerStyles.confirmation}`}>
                      <input name="confirmation" type="checkbox" required /> <span>I confirm my selected offer decision.<span aria-hidden="true" className={offerStyles.requiredMark}>*</span></span>
                    </label>
                    <div className={`flex flex-wrap gap-3 ${offerStyles.actions}`}>
                      <p className="text-sm text-slate-700">Contact HR for an authorized current offer if you wish to accept.</p>
                      <PortalSubmitButton
                        className="btn btn-secondary"
                        name="decision"
                        value="decline"
                        type="submit"
                      >
                        Decline Offer
                      </PortalSubmitButton>
                    </div>
                  </PortalForm>
                </div>
              ) : (
                <p className={`${offerStyles.status}`}>
                  Offer details will appear here when released by admin.
                </p>
              )
            ) : selectedStage?.order === 5 ? (
              selectedStageIsLocked ? (
                <p className={`${offerStyles.status}`}>
                  Employment agreement unlocks after offer acceptance.
                </p>
              ) : selectedStageIsReview ? (
                <p className={`${offerStyles.status} ${offerStyles.attention}`}>Stage 5 submitted and under review.</p>
              ) : selectedStageIsComplete ? (
                <p className={`${offerStyles.status} ${offerStyles.complete}`}>Employment agreement completed.</p>
              ) : selectedStageIsRejected ? (
                <p className={`${offerStyles.status} ${offerStyles.declined}`}>Stage 5 was not approved and further action depends on Zentric Analytics LTD.</p>
              ) : !revision || !agreement || !["Released", "Correction Requested"].includes(agreement.status) ||
                    (agreement.status === "Correction Requested" && agreementCorrection?.agreementRevisionId !== revision.id) ? (
                <p className={`${offerStyles.status}`}>Your employment agreement is being prepared. You will be notified when it is ready. Employment agreement stage is now available.</p>
              ) : (
                <div className={`${formStyles.documentLayout}`}>
                  <article className={`space-y-4 ${formStyles.section} ${formStyles.agreement}`}>
                    <div><h3 className={`text-lg font-bold text-ink ${formStyles.heading}`}>{revision.title}</h3><p className="text-sm text-slate-600">Version {revision.version} · Released {formatDate(revision.releasedAt)}</p></div>
                    <h4 className={`${formStyles.subheading} ${formStyles.roleScheduleHeading}`}>Role schedule</h4>
                    <div className={`grid gap-3 text-sm md:grid-cols-2 ${formStyles.schedule}`}>
                      {[ ["Role offered", roleSchedule.roleOffered], ["Department/team", roleSchedule.departmentTeam], ["Reporting manager", roleSchedule.reportingManager], ["Start date", roleSchedule.startDate], ["Work mode", roleSchedule.workMode], ["Compensation/salary", roleSchedule.compensationSalary], ["Probation period", roleSchedule.probationPeriod], ["Working hours/schedule", roleSchedule.workingHours], ["Duties and responsibilities", roleSchedule.dutiesAndResponsibilities], ["Confidentiality/data protection", roleSchedule.confidentialityAndDataProtection], ["Equipment/system access", roleSchedule.equipmentAndSystemAccess], ["Special conditions", roleSchedule.specialConditions], ["Agreement expiry date", roleSchedule.agreementExpiryDate] ].map(([label, value]) => value ? <p className="whitespace-pre-wrap" key={label as string}><strong>{label as string}:</strong> {String(value)}</p> : null)}
                    </div>
                    <div className={`${formStyles.reading} ${formStyles.agreementText}`}><h4 className={`font-bold text-ink ${formStyles.subheading}`}>Employment agreement text</h4><p className="mt-2 whitespace-pre-wrap">{revision.agreementText}</p></div>
                  </article>
                  <PortalForm stage="stage5" action={submitStage5} className={`${formStyles.form} ${formStyles.controls}`}>
                    <input type="hidden" name="expectedAgreementRevisionId" value={revision.id} />
                    {agreement.status === 'Correction Requested' && agreementCorrection && <>
                      <input type="hidden" name="expectedCorrectionSubmissionId" value={agreementCorrection.submissionId} />
                      <p className={`whitespace-pre-wrap ${offerStyles.status} ${offerStyles.attention}`}>{agreementCorrection.instructions}</p>
                    </>}

                    <h3 className={`${formStyles.heading} ${formStyles.declarationHeading}`}>Declarations and electronic signature</h3>
                    {[ ["agreementRead", "I have read the employment agreement and role schedule."], ["understanding", "I understand this agreement forms part of the employment process with Zentric Analytics LTD."], ["onboardingStillRequired", "I understand that employment remains subject to completion of required onboarding, policy acknowledgements, and final HR approval."], ["accuracy", "I confirm the information I submit is accurate to the best of my knowledge."], ["electronicSignatureConsent", "I consent to sign electronically."] ].map(([name, label]) => <label className="flex gap-2 text-sm font-semibold" key={name}><input name={name} type="checkbox" required /> {label}</label>)}
                    <label className="block text-sm font-semibold">Type full legal name as electronic signature<input className="input mt-1" name="signatureName" required /></label>
                    <PortalSubmitButton className="btn btn-primary" type="submit">Submit signed agreement</PortalSubmitButton>
                  </PortalForm>
                </div>
              )
            ) : selectedStage?.order === 6 ? (
              selectedStageIsLocked ? (
                <p className={`${offerStyles.status}`}>Onboarding unlocks after employment agreement approval.</p>
              ) : selectedStageIsReview ? (
                <p className={`${offerStyles.status} ${offerStyles.attention}`}>Onboarding submitted and under HR review.</p>
              ) : selectedStageIsComplete ? (
                <p className={`${offerStyles.status} ${offerStyles.complete}`}>Onboarding completed.</p>
              ) : selectedStageIsRejected ? (
                <p className={`${offerStyles.status} ${offerStyles.declined}`}>Onboarding was not approved. Follow instructions from Zentric Analytics LTD.</p>
              ) : (
                <PortalForm stage="stage6" action={submitStage6} className={`${formStyles.form} ${formStyles.controls}`}>

                  {selectedStageStatus === "Correction Requested" ? <p className={`${offerStyles.status} ${offerStyles.attention}`}>Correction requested. Please review HR notes and resubmit onboarding.</p> : null}
                  <p className={`${formStyles.notice}`}>Payroll/statutory details are collected only for employment administration and are not shown in public summaries.</p>
                  {[
                    ["Personal confirmation", [["fullLegalName","Full legal name", application.applicant.fullName, "text"],["preferredName","Preferred name (optional)", "", "text"],["dateOfBirth","Date of birth", "", "date"],["residentialAddress","Residential address", "", "textarea"],["currentCity","Current city", application.applicant.location ?? "", "text"],["stateOfResidence","State of residence", "", "text"],["nationality","Nationality", "", "text"],["phoneNumber","Phone number", application.applicant.phone ?? "", "tel"],["email","Email", application.applicant.email, "email"]]],
                    ["Employment readiness", [["confirmedStartDate","Confirmed start date", roleSchedule.startDate ?? "", "date"],["preferredStartDateNotes","Preferred start-date notes (optional)", "", "textarea"],["workModeReadiness","Work mode readiness", "", "textarea"],["equipmentNeeds","Equipment needs", "", "textarea"],["internetPowerReadiness","Internet/power readiness", "", "textarea"],["availabilityForOrientation","Availability for orientation", "", "textarea"],["emergencyStartConstraints","Emergency start constraints (optional)", "", "textarea"]]],
                    ["Next of kin / emergency contact", [["nextOfKinName","Next of kin name", "", "text"],["nextOfKinRelationship","Next of kin relationship", "", "text"],["nextOfKinPhone","Next of kin phone", "", "tel"],["nextOfKinEmail","Next of kin email (optional)", "", "email"],["nextOfKinAddress","Next of kin address (optional)", "", "textarea"],["emergencyContactName","Emergency contact name", "", "text"],["emergencyContactRelationship","Emergency contact relationship", "", "text"],["emergencyContactPhone","Emergency contact phone", "", "tel"],["emergencyContactAddress","Emergency contact address (optional)", "", "textarea"]]],
                  ].map(([title, fields]) => <section className={`${formStyles.section}`} key={title as string}><h3 className={`font-bold text-ink ${formStyles.heading}`}>{title as string}</h3><div className={`mt-4 grid gap-4 md:grid-cols-2 ${formStyles.fields}`}>{(fields as string[][]).map(([name,label,defaultValue,type]) => <label className="block text-sm font-semibold" key={name}>{label}{type === "textarea" ? <textarea className="input mt-1 min-h-24" name={name} defaultValue={defaultValue} required={!label.includes("optional")} /> : <input className="input mt-1" name={name} type={type} defaultValue={defaultValue} required={!label.includes("optional")} />}</label>)}</div></section>)}
                  <section className={`${formStyles.section}`}><h3 className={`font-bold text-ink ${formStyles.heading} ${formStyles.headingWithHint}`}>Uploads</h3><p className={`mt-2 text-sm text-slate-600 ${formStyles.hint}`}>Maximum 20 MB per file and 24 MB combined. HR may request evidence for employment eligibility; do not assume nationality or an identity document determines eligibility.</p>{eligibilityRequirement && <p className="mt-2 whitespace-pre-wrap text-sm text-slate-700">{candidateEligibilityInstructions}</p>}<div className={`mt-4 grid gap-4 md:grid-cols-2 ${formStyles.fields}`}><label className="block text-sm font-semibold">Additional onboarding document (optional)<input className="input mt-1" name="additionalDocument" type="file" accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.webp" /></label>{eligibilityRequirement && (eligibilityRequirement.status === "PENDING_SUBMISSION" || eligibilityRequirement.status === "REJECTED" || eligibilityExpired) && <label className="block text-sm font-semibold">Employment eligibility evidence requested by HR<input className="input mt-1" name="employmentEligibilityDocument" type="file" accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.webp" /></label>}</div></section>
                  <section className={`space-y-3 ${formStyles.section}`}><h3 className={`font-bold text-ink ${formStyles.heading}`}>Declarations and e-signature</h3>{[["declarationAccuracy","I confirm the information is accurate."],["employmentAdministrationConsent","I consent to Zentric Analytics LTD processing this information for employment administration."],["finalApprovalAcknowledgement","I understand onboarding remains subject to policy acknowledgements and final HR approval."],["changeNotificationAgreement","I agree to notify HR if onboarding information changes."],["electronicSignatureConsent","I consent to sign electronically."]].map(([name,label]) => <label className="flex gap-2 text-sm font-semibold" key={name}><input name={name} type="checkbox" required /> {label}</label>)}<label className="block text-sm font-semibold">Type full legal name as electronic signature<input className="input mt-1" name="signatureName" required /></label></section>
                  <PortalSubmitButton className="btn btn-primary" type="submit">Submit onboarding for HR review</PortalSubmitButton>
                </PortalForm>
              )
            ) : selectedStage?.order === 7 ? (
              selectedStageIsLocked ? (
                <p className={`${offerStyles.status}`}>Policy and access acknowledgements unlock after onboarding approval.</p>
              ) : selectedStageIsReview ? (
                <p className={`${offerStyles.status} ${offerStyles.attention}`}>Your acknowledgements were submitted and are under HR review.</p>
              ) : selectedStageIsComplete ? (
                <p className={`${offerStyles.status} ${offerStyles.complete}`}>Acknowledgements completed.</p>
              ) : selectedStageIsRejected ? (
                <p className={`${offerStyles.status} ${offerStyles.declined}`}>Acknowledgements were not approved. Follow instructions from Zentric Analytics LTD.</p>
              ) : (
                <PortalForm stage="stage7" action={submitStage7} className={`${formStyles.form} ${formStyles.controls}`}>

                  {selectedStageStatus === "Correction Requested" ? <p className={`${offerStyles.status} ${offerStyles.attention}`}>Correction requested. Please review HR instructions and resubmit your acknowledgements.</p> : null}
                  <p className={`${formStyles.notice}`}>Review each acknowledgement carefully.</p>
                  {[
                    ["Data Privacy Acknowledgement", "privacyAcknowledgement", ["I understand Zentric Analytics LTD may process my personal information for employment administration, HR records, onboarding support, security, compliance, communication, and lawful business purposes.", "I will provide accurate information and update HR if information changes.", "I understand company records may be retained according to legal, HR, and business requirements."]],
                    ["Company Policy Acknowledgement", "policyAcknowledgement", ["I have reviewed and agree to follow company policies and procedures.", "I understand policies may be updated and I may be required to acknowledge updated versions.", "I understand policy violations may lead to disciplinary action, access restriction, or termination depending on severity and applicable law."]],
                    ["Confidentiality Acknowledgement", "confidentialityAcknowledgement", ["I will keep confidential all company, client, customer, partner, employee, candidate, financial, technical, operational, business, source-code, system, credential, provider, payment, and internal process information.", "I will not share confidential information with unauthorized persons.", "I will not copy, export, retrieve, or misuse company data except as authorized for assigned work.", "Confidentiality duties continue after employment or engagement ends where applicable."]],
                    ["System Access and Company Property Acknowledgement", "systemAccessAcknowledgement", ["Company system access, credentials, tokens, devices, documents, files, software, dashboards, internal tools, or property remain company-controlled.", "I will use access only for approved work purposes and will not share passwords, tokens, API keys, SSH keys, admin access, source code, customer/provider data, or internal documents.", "I will immediately report suspected compromise, lost devices, accidental disclosure, or unauthorized access and return or delete company property/data when requested."]],
                    ["Communication and Professional Conduct Acknowledgement", "communicationAcknowledgement", ["I will use approved communication channels professionally.", "I will not misrepresent Zentric Analytics LTD or contact clients, partners, vendors, or applicants outside authorized duties.", "I will maintain respectful and lawful conduct in workplace communications."]],
                  ].map(([title, name, items]) => <section className={`${formStyles.section} ${formStyles.policySection}`} key={name as string}><h3 className={`font-bold text-ink ${formStyles.heading}`}>{title as string}</h3><ul className={`mt-3 list-disc space-y-2 pl-5 text-sm leading-6 text-slate-700 ${formStyles.reading} ${formStyles.policy}`}>{(items as string[]).map((item) => <li key={item}>{item}</li>)}</ul><label className="mt-4 flex gap-2 text-sm font-semibold"><input name={name as string} type="checkbox" required /> I acknowledge this section.</label></section>)}
                  <section className={`space-y-3 ${formStyles.section}`}><h3 className={`font-bold text-ink ${formStyles.heading}`}>Final Declaration and E-Signature</h3>{[["finalDeclaration","I have read and understood these acknowledgements, and my acknowledgements are truthful."],["finalHrApprovalUnderstanding","I understand this stage is not final hiring completion and Stage 8 final HR approval is still required."],["electronicSignatureConsent","I consent to sign electronically."]].map(([name,label]) => <label className="flex gap-2 text-sm font-semibold" key={name}><input name={name} type="checkbox" required /> {label}</label>)}<label className="block text-sm font-semibold">Optional note to HR<textarea className="input mt-1 min-h-20" name="candidateNote" maxLength={1000} /></label><label className="block text-sm font-semibold">Type full legal name as electronic signature<input className="input mt-1" name="signatureName" required /></label></section>
                  <PortalSubmitButton className="btn btn-primary" type="submit">Submit acknowledgements for HR review</PortalSubmitButton>
                </PortalForm>
              )
            ) : selectedStage?.order === 8 ? (
              selectedStageIsLocked ? (
                <p className={`${offerStyles.status}`}>Final HR approval unlocks after policy and access acknowledgements are approved.</p>
              ) : selectedStageStatus === "Correction Requested" ? (
                <p className={`whitespace-pre-wrap ${offerStyles.status} ${offerStyles.attention}`}>{stageEightNote ?? 'A final HR review item needs attention. Contact the hiring team for current instructions.'}</p>
              ) : selectedStageIsComplete ? (
                <p className={`${offerStyles.status} ${offerStyles.complete}`}>Final HR approval completed. Your hiring workflow is complete. HR will contact you with next operational steps.</p>
              ) : selectedStageIsRejected ? (
                <p className={`whitespace-pre-wrap ${offerStyles.status} ${offerStyles.declined}`}>{stageEightNote ?? 'Final HR approval was not completed. Contact the hiring team for more information.'}</p>
              ) : (
                <p className={`${offerStyles.status}`}>Your application is in final HR review. Zentric Analytics LTD is reviewing your completed employee file.</p>
              )
            ) : (
              <p className={`${offerStyles.status}`}>
                This stage is available in your application tracker. Follow any
                instructions from the hiring team to continue.
              </p>
            )}
          </section>

        </div>}
        </section>
      </PageShell>
    </div>
  );
}
