import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";
import { requireRecruitmentRead, assertRecruitmentStageAccess } from "@/lib/hr/recruitment/stage-access";
import { recruitmentTransitionMaps, type RecruitmentApplicationStatus } from "@/lib/hr/recruitment/states";
import { prisma } from "@/lib/prisma";
import { WorkflowActionForm } from "./WorkflowActionForm";
import { assessmentResponse } from "@/lib/hr/recruitment/candidate-assessments";
import { screeningProgress } from "@/lib/hr/recruitment/screening-progress";
import { WorkflowExceptions } from "./WorkflowExceptions";
import { isPrimaryAdministrator } from "@/lib/hr/permissions/primary-admin";
import { canReviewVacancyOffer } from "@/lib/hr/recruitment/delegation";
import { OrganizationRecordForm, type OrganizationField } from "@/components/OrganizationRecordForm";
import { createOfferWithStateAction } from "./actions";
import { formatInterviewTime } from "@/lib/hr/recruitment/interview-time";
import { historicalStageRepair } from "@/lib/hr/recruitment/stage-status";
import { StageAuthorityError } from "@/lib/hr/recruitment/stage-authority-error";
import { readEmploymentStartReadiness, readOfferStartIssuanceIssue, usableWorksiteTimezone, formatEmploymentStart } from "@/lib/hr/recruitment/employment-start";
import { offerPositionIssues, offerWorksiteIssue } from "@/lib/hr/recruitment/offer-placement";

const label = (value: string) => value.replaceAll("_", " ");

export default async function RecruitmentTools({ params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuthenticatedUser();
  const { id } = await params;
  try {
    await requireRecruitmentRead(id);
  } catch (error) {
    if (error instanceof StageAuthorityError) notFound();
    throw error;
  }
  // UI capabilities are scoped to this application; server actions independently recheck them.
  const team = await prisma.$transaction(tx => assertRecruitmentStageAccess(tx, { applicationId: id, organizationId: auth.user.organizationId, actorUserId: auth.user.id, stage: 3 })).then(() => true, () => false);
  const primary = isPrimaryAdministrator({ ...auth.user, roles: auth.roles });
  const canPrepareOffer = team || primary;
  auth.permissions = new Set(auth.permissions);
  const recruitmentControls = ["application.review", "application.request_information", "application.shortlist", "application.hold", "application.reject", "interview.schedule", "interview.reschedule", "interview.cancel", "assessment.create"] as const;
  for (const permission of recruitmentControls) {
    if (!team) auth.permissions.delete(permission);
    else if (!permission.startsWith("offer.")) auth.permissions.add(permission);
  }

  const organizationId = auth.user.organizationId;
  const now = new Date();
  const [application, users, departments, legalEntities, grades] = await Promise.all([
    prisma.jobApplication.findFirst({
      where: { id, organizationId },
      include: {
        applicant: true,
        stages: { where: { stageOrder: { lte: 3 } }, include: {
          approvals: { select: { action: true } }, submissions: { orderBy: { version: 'desc' } },
        } },
        documents: { select: { id: true, kind: true, fileName: true, mimeType: true, sizeBytes: true, createdAt: true } },
      },
    }),
    prisma.hrUser.findMany({ where: { organizationId, status: "ACTIVE" }, orderBy: { email: "asc" } }),
    prisma.hrDepartment.findMany({ where: { organizationId, status: "ACTIVE" }, orderBy: { name: "asc" } }),
    prisma.hrLegalEntity.findMany({ where: { organizationId }, select: { id: true, name: true, status: true, effectiveFrom: true, effectiveTo: true } }),
    prisma.hrGrade.findMany({ where: { organizationId, status: "ACTIVE" }, orderBy: { name: "asc" } }),
  ]);
  if (!application?.recruitmentStatus) notFound();
  const [vacancy, history, interviews, assessments, answers, offer, audits] = await Promise.all([
    application.vacancyId ? prisma.hrVacancy.findFirst({
      where: { id: application.vacancyId, organizationId },
      include: { department: true, hiringTeam: true, responsibleHrUser: { select: { email: true } } },
    }) : null,
    prisma.hrApplicationStageHistory.findMany({ where: { applicationId: application.id }, orderBy: { createdAt: "desc" } }),
    prisma.hrInterview.findMany({ where: { applicationId: application.id }, include: { participants: true, feedback: true }, orderBy: { startsAt: "desc" } }),
    prisma.hrAssessment.findMany({ where: { applicationId: application.id, organizationId }, orderBy: { createdAt: "desc" } }),
    prisma.hrApplicationAnswer.findMany({ where: { applicationId: application.id }, orderBy: { questionKey: "asc" } }),
    prisma.hrRecruitmentOffer.findUnique({
      where: { applicationId: application.id },
      include: { versions: { orderBy: { version: "desc" } }, approvals: true, activeVersion: true, acceptedVersion: true },
    }),
    prisma.hrAuditEvent.findMany({
      where: { organizationId, entityId: { in: [application.id] } },
      orderBy: { createdAt: "desc" },
      take: 20,
    }),
  ]);
  const [progress, legacyOffer, worksite] = await Promise.all([
    screeningProgress(prisma, { applicationId: application.id, organizationId }),
    prisma.offer.findUnique({ where: { applicationId: id }, select: { id: true } }),
    vacancy?.locationId ? prisma.hrLocation.findFirst({ where: { id: vacancy.locationId, organizationId }, select: { legalEntityId: true, timezone: true, status: true, effectiveFrom: true, effectiveTo: true } }) : null,
  ]);
  const screeningComplete = application.stages.some(stage => stage.stageOrder === 3 && ["Approved", "Completed"].includes(stage.status));
  const decidingOwnOffer = offer?.activeVersion?.createdById === auth.user.id;
  const canApproveOffer = Boolean(vacancy && offer?.status === "PENDING_APPROVAL" && application.currentStageOrder === 4 && screeningComplete &&
    auth.permissions.has("offer.approve") && (primary || (!decidingOwnOffer && await canReviewVacancyOffer(prisma, {
      organizationId, vacancyId: vacancy.id, actorUserId: auth.user.id,
    }, vacancy))));
  const current = application.recruitmentStatus as RecruitmentApplicationStatus;
  const openApplication = !application.deletedAt && !["Rejected", "Withdrawn", "Hired"].includes(application.status) &&
    !["REJECTED", "WITHDRAWN", "HIRED", "ON_HOLD"].includes(application.recruitmentStatus);
  const mayDraftOffer = openApplication && application.currentStageOrder === 4 && canPrepareOffer && auth.permissions.has("offer.create") &&
    (["FINAL_REVIEW", "OFFER_DRAFT"].includes(current) || (current === "OFFER_PENDING_APPROVAL" && (offer?.status === "REJECTED" ||
      (offer?.status === "APPROVED" && offer.activeVersion?.startKind && !offer.activeVersion.startPolicyId)))) &&
    !["ISSUED", "ACCEPTED"].includes(offer?.status ?? "");
  const worksiteIssue = offerWorksiteIssue(vacancy, worksite, now);
  const positions = mayDraftOffer && screeningComplete && vacancy && worksite && !worksiteIssue ? await prisma.hrPosition.findMany({
    where: {
      organizationId,
      ...(primary ? { OR: [
        { departmentId: vacancy.departmentId },
        { lifecycleStatus: { in: ["OPEN", "PARTIALLY_FILLED"] } },
        { title: { equals: vacancy.title, mode: "insensitive" } },
      ] } : { departmentId: vacancy.departmentId }),
    },
    select: {
      id: true, code: true, title: true, departmentId: true, legalEntityId: true, gradeId: true,
      status: true, effectiveFrom: true, effectiveTo: true, lifecycleStatus: true,
      department: { select: { name: true, organizationId: true, status: true } },
    },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
  }) : [];
  const entityById = new Map(legalEntities.map(entity => [entity.id, entity]));
  const positionChecks = vacancy && worksite ? positions.map(position => ({
    position,
    issues: offerPositionIssues({
      organizationId, vacancy, worksite, position, now,
      legalEntity: position.legalEntityId ? entityById.get(position.legalEntityId) ?? null : null,
    }),
  })) : [];
  const eligiblePositions = positionChecks.filter(check => !check.issues.length).map(check => check.position)
    .sort((first, second) => first.title.localeCompare(second.title));
  const excludedPositions = positionChecks.filter(check => check.issues.length);
  const startReadiness = mayDraftOffer && vacancy?.locationId && worksite && !worksiteIssue
    ? await readEmploymentStartReadiness(prisma, { organizationId, worksiteId: vacancy.locationId, legalEntityId: worksite.legalEntityId }, now)
    : null;
  const issuanceIssue = offer?.activeVersion && ["DRAFT", "PENDING_APPROVAL", "APPROVED"].includes(offer.status)
    ? await readOfferStartIssuanceIssue(prisma, organizationId, offer.activeVersion, now) : null;
  const draftFields: OrganizationField[] = [
    { name: "applicationId", label: "", type: "hidden", defaultValue: application.id },
    { name: "expectedApplicationVersion", label: "", type: "hidden", defaultValue: String(application.version) },
    { name: "positionId", label: "Approved open position", required: true, options: eligiblePositions.map(position => ({ value: position.id, label: `${position.title} · ${position.department.name}` })), prerequisite: { href: "/hr/admin/positions", label: "Manage positions" } },
    { name: "positionTitle", label: "Offer title", required: true, maxLength: 160, defaultValue: application.roleAppliedFor },
    { name: "departmentId", label: "Department", required: true, dependsOn: "positionId", options: eligiblePositions.flatMap(position => departments.filter(department => department.id === position.departmentId).map(department => ({ value: department.id, label: department.name, parent: position.id }))) },
    { name: "legalEntityId", label: "Legal entity", required: true, dependsOn: "positionId", options: eligiblePositions.flatMap(position => legalEntities.filter(entity => entity.id === position.legalEntityId).map(entity => ({ value: entity.id, label: entity.name, parent: position.id }))) },
    { name: "gradeId", label: "Grade", dependsOn: "positionId", options: eligiblePositions.flatMap(position => grades.filter(grade => (!position.gradeId || grade.id === position.gradeId) && (!vacancy?.gradeId || grade.id === vacancy.gradeId)).map(grade => ({ value: grade.id, label: grade.name, parent: position.id }))) },
    { name: "managerId", label: "Manager", options: users.map(user => ({ value: user.id, label: user.email })) },
    { name: "employmentType", label: "Employment type", required: true, defaultValue: vacancy?.employmentType ?? "FULL_TIME", options: ["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN", "TEMPORARY"].map(value => ({ value, label: label(value) })) },
    { name: "salary", label: "Salary", type: "number", min: "0.01", step: "0.01", required: true },
    { name: "currency", label: "Currency", required: true, defaultValue: vacancy?.currency ?? "NGN", maxLength: 3 },
    { name: "payFrequency", label: "Pay frequency", required: true, defaultValue: "MONTHLY", maxLength: 40 },
    { name: "location", label: "Location", maxLength: 160 },
    { name: "workMode", label: "Work mode", required: true, defaultValue: vacancy?.workMode ?? "REMOTE", options: ["REMOTE", "HYBRID", "ONSITE"].map(value => ({ value, label: label(value) })) },
    { name: "startKind", label: "Contractual start type", required: true, defaultValue: "DATE_ONLY", options: [
      { value: "DATE_ONLY", label: "Worksite calendar date" }, { value: "DATE_TIME", label: "Worksite local date and time" },
    ] },
    { name: "startDate", label: "Contractual start date", type: "date", required: true },
    { name: "startTime", label: "Contractual start time", type: "time", required: true, visibleWhen: { field: "startKind", value: "DATE_TIME" } },
    { name: "probationPeriod", label: "Probation period", maxLength: 80 },
    { name: "contractType", label: "Contract type", required: true, defaultValue: "PERMANENT", maxLength: 80 },
    { name: "expiresAt", label: `Offer expiry (${worksite?.timezone ?? "worksite local time"})`, type: "datetime-local", required: true },
    { name: "terms", label: "Applicant-visible terms and conditions", type: "textarea", required: true },
  ];
  const canRepair = team && historicalStageRepair(application, application.stages, Boolean(offer || legacyOffer)).stage !== null;
  const interviewReplacements = interviews.filter(row => progress.interviewReplacements.some(item => item.id === row.id));
  const assessmentReplacements = assessments.filter(row => progress.assessmentReplacements.some(item => item.id === row.id));
  return <main className="space-y-7">
    <header>
      <Link className="text-sm font-semibold text-teal-800 underline" href={`/hr/recruitment/${id}`}>Back to stage review</Link>
      <p className="text-sm font-bold uppercase tracking-widest text-teal-700">{application.applicationReference}</p>
      <h1 className="mt-2 text-3xl font-bold">Recruitment tools</h1>
      <p className="mt-2 font-semibold">{application.applicant.fullName}</p>
      <nav aria-label="Recruitment tool sections" className="mt-4 flex flex-wrap gap-4 text-sm font-semibold text-teal-800">
        <a href="#screening" className="underline">Interviews and assessments</a>
        <a href="#offers" className="underline">Versioned offers</a>
        <a href="#case-actions" className="underline">Case actions</a>
      </nav>
      <p className="mt-2 text-slate-600">{application.applicant.applicantNumber} · {application.roleAppliedFor} · {label(current)} · v{application.version}</p>
    </header>

    <details className="rounded-2xl border bg-white p-5">
        <summary className="cursor-pointer text-lg font-bold">Complete applicant record</summary>
        <dl className="mt-4 grid gap-3 sm:grid-cols-2">
          <Info name="Email" value={application.applicant.email} />
          <Info name="Phone" value={application.applicant.phone ?? "Not provided"} />
          <Info name="Location" value={application.applicant.location ?? "Not provided"} />
          <Info name="Submitted" value={application.createdAt.toLocaleString()} />
          <Info name="Vacancy" value={vacancy ? `${vacancy.vacancyNumber} · ${vacancy.title}` : application.roleAppliedFor} />
          <Info name="Hiring Team" value={vacancy?.hiringTeam.name ?? "Not assigned"} />
          <Info name="Responsible HR" value={vacancy?.responsibleHrUser?.email ?? "Not assigned — named HR person required"} />
          <Info name="Skills" value={application.skills || "Not provided"} />
        </dl>
        <h3 className="mt-6 font-bold">Application statement</h3>
        <p className="mt-2 whitespace-pre-wrap text-sm text-slate-700">{application.message || "Not provided"}</p>
        <h3 className="mt-6 font-bold">Screening answers</h3>
        <div className="mt-2 space-y-2">{answers.map((answer) => <article className="rounded-xl bg-slate-50 p-3" key={answer.id}><strong>{answer.questionKey}</strong><pre className="mt-1 whitespace-pre-wrap text-sm">{JSON.stringify(answer.answer, null, 2)}</pre></article>)}</div>
        {!answers.length ? <p className="mt-2 text-sm text-slate-500">No additional screening answers.</p> : null}
        <h3 className="mt-6 font-bold">Documents and exact versions</h3>
        <ul className="mt-2 space-y-2">{application.documents.map((document) => <li className="rounded-xl bg-slate-50 p-3" key={document.id}>{document.kind}: {document.fileName} <span className="text-slate-500">({document.mimeType}, {document.sizeBytes} bytes · uploaded {document.createdAt.toLocaleString()})</span></li>)}</ul>
      </details>

    <div id="screening" className="space-y-7">
    {openApplication && auth.permissions.has("interview.schedule") && !offer && application.currentStageOrder <= 3 &&
      (interviewReplacements.length > 0 || ['SHORTLISTED', 'INTERVIEW_PENDING', 'FINAL_REVIEW'].includes(application.recruitmentStatus)) ? <section className="rounded-2xl border bg-white p-5">
      <h2 className="text-xl font-bold">Schedule interview</h2>
      <WorkflowActionForm actionName="scheduleInterview" submitLabel="Schedule and notify panel" className="mt-4 grid gap-3 md:grid-cols-2">
        <input type="hidden" name="applicationId" value={application.id} />
        {interviewReplacements.length > 0 && <label>Replace cancelled interview<select className="input" name="replacesInterviewId" required>
          <option value="">Select an interview</option>{interviewReplacements.map(row => <option key={row.id} value={row.id}>{row.title} · {row.startsAt.toUTCString()}</option>)}
        </select></label>}
        <input className="input" name="title" placeholder="Interview title" required />
        <input className="input" name="timeZone" defaultValue="UTC" required />
        <input className="input" name="startsAt" type="datetime-local" required />
        <input className="input" name="endsAt" type="datetime-local" required />
        <input className="input" name="location" placeholder="Location" />
        <input className="input" name="meetingUrl" type="url" placeholder="Meeting URL" />
        <select className="input md:col-span-2" name="participantUserIds" multiple required>{users.map((user) => <option value={user.id} key={user.id}>{user.email}</option>)}</select>
      </WorkflowActionForm>
    </section> : null}

    <section>
      <h2 className="text-xl font-bold">Interviews and private feedback</h2>
      <div className="mt-3 grid gap-4 xl:grid-cols-2">{interviews.map((interview) => {
        const ownFeedback = interview.feedback.find((item) => item.interviewerId === auth.user.id);
        const assigned = interview.participants.some((item) => item.userId === auth.user.id);
        return <article className="rounded-2xl border bg-white p-4" key={interview.id}>
          <strong>{interview.title}</strong>
          <p className="text-sm text-slate-600">{formatInterviewTime(interview.startsAt, interview.timeZone)} · {interview.status} · v{interview.version}</p>
          <p className="text-sm text-slate-600">{interview.feedback.filter((item) => item.status === "SUBMITTED").length}/{interview.participants.length} final feedback submissions</p>
          {interview.status === "SCHEDULED" ? <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {auth.permissions.has("interview.reschedule") ? <WorkflowActionForm actionName="manageInterview" submitLabel="Reschedule">
              <HiddenInterview applicationId={application.id} interviewId={interview.id} version={interview.version} action="RESCHEDULE" />
              <input className="input w-full" name="startsAt" type="datetime-local" required />
              <input className="input w-full" name="endsAt" type="datetime-local" required />
              <input className="input w-full" name="timeZone" defaultValue={interview.timeZone} required />
              <input className="input w-full" name="reason" placeholder="Reschedule reason" required />
            </WorkflowActionForm> : null}
            {auth.permissions.has("interview.cancel") ? <WorkflowActionForm actionName="manageInterview" submitLabel="Cancel interview">
              <HiddenInterview applicationId={application.id} interviewId={interview.id} version={interview.version} action="CANCEL" />
              <input className="input w-full" name="reason" placeholder="Cancellation reason" required />
            </WorkflowActionForm> : null}
            <WorkflowActionForm actionName="manageInterview" submitLabel="Mark completed">
              <HiddenInterview applicationId={application.id} interviewId={interview.id} version={interview.version} action="COMPLETE" />
              <input className="input w-full" name="reason" placeholder="Completion reason" required />
            </WorkflowActionForm>
          </div> : null}
          {assigned && auth.permissions.has("interview.feedback.submit") ? <WorkflowActionForm actionName="feedback" submitLabel={ownFeedback?.status === "SUBMITTED" ? "Feedback locked" : "Save feedback"}>
            <input type="hidden" name="applicationId" value={application.id} />
            <input type="hidden" name="interviewId" value={interview.id} />
            <select className="input w-full" name="mode" disabled={ownFeedback?.status === "SUBMITTED"}><option value="DRAFT">Save draft</option><option value="SUBMIT">Submit and lock</option></select>
            <input className="input w-full" name="score" type="number" min={0} max={100} defaultValue={(ownFeedback?.scores as { overall?: number } | null)?.overall} required />
            <input className="input w-full" name="recommendation" placeholder="Recommendation" defaultValue={ownFeedback?.recommendation ?? ""} required />
            <textarea className="input w-full" name="comments" placeholder="Private comments" defaultValue={ownFeedback?.comments ?? ""} />
          </WorkflowActionForm> : null}
        </article>;
      })}</div>
    </section>

    <section className="grid gap-5 xl:grid-cols-2">
      <div>
        <h2 className="text-xl font-bold">Assessments</h2>
        {openApplication && auth.permissions.has("assessment.create") && application.currentStageOrder <= 3 ? <WorkflowActionForm actionName="createAssessment" submitLabel="Create assessment" className="mt-3 rounded-2xl border bg-white p-4 space-y-2">
          <input type="hidden" name="applicationId" value={application.id} />
          {assessmentReplacements.length > 0 && <label>Replace cancelled assessment<select className="input" name="replacesAssessmentId" required>
            <option value="">Select an assessment</option>{assessmentReplacements.map(row => <option key={row.id} value={row.id}>{row.assessmentType} · {row.createdAt.toUTCString()}</option>)}
          </select></label>}
          <input className="input w-full" name="assessmentType" placeholder="Assessment type" required />
          <textarea className="input w-full" name="instructions" placeholder="Instructions" required />
          <select className="input w-full" name="evaluatorId" required><option value="">Evaluator</option>{users.map((user) => <option value={user.id} key={user.id}>{user.email}</option>)}</select>
          <input className="input w-full" name="dueAt" type="datetime-local" />
        </WorkflowActionForm> : null}
        {assessments.map((assessment) => <article className="mt-3 rounded-2xl border bg-white p-4" key={assessment.id}>
          <strong>{assessment.assessmentType}</strong><p className="text-sm text-slate-600">{assessment.status} · v{assessment.version} · due {assessment.dueAt?.toLocaleString() ?? "not set"}</p>
          <p className="whitespace-pre-wrap">{assessment.instructions}</p>
          {(team || assessment.evaluatorId === auth.user.id) && application.stages.filter(stage => stage.stageOrder === 3).flatMap(stage => stage.submissions).map(submission => {
            const response = assessmentResponse(submission.payload, assessment.id);
            return response ? <section key={submission.id} className="my-3 rounded border p-3"><h3 className="font-semibold">Candidate response</h3><p className="whitespace-pre-wrap">{response}</p><p>Submitted: {submission.submittedAt?.toUTCString()}</p></section> : null;
          })}
          {auth.permissions.has("assessment.evaluate") && !["COMPLETED", "CANCELLED"].includes(assessment.status) ? <WorkflowActionForm actionName="evaluateAssessment" submitLabel="Update assessment">
            <input type="hidden" name="assessmentId" value={assessment.id} /><input type="hidden" name="applicationId" value={application.id} /><input type="hidden" name="expectedVersion" value={assessment.version} />
            <select className="input w-full" name="to"><option>IN_PROGRESS</option><option>COMPLETED</option><option>CANCELLED</option></select>
            <input className="input w-full" name="score" type="number" min={0} max={100} placeholder="Score 0–100 for completion" />
            <input className="input w-full" name="outcome" placeholder="Outcome" />
            <textarea className="input w-full" name="comments" placeholder="Evaluator comments" />
          </WorkflowActionForm> : null}
        </article>)}
      </div>

      </section>
    </div>

    <section id="offers" className="rounded-2xl border bg-white p-5">
      <div>
        <h2 className="text-xl font-bold">Versioned offer</h2>
        {openApplication && application.currentStageOrder === 4 && <aside className="mt-3 rounded-xl border p-3 text-sm" aria-label="Offer readiness">
          <h3 className="font-semibold">Offer readiness</h3>
          <ul className="mt-2 space-y-2">
            <li>Application · {screeningComplete ? "Stage 3 review complete." : "Complete Stage 3 review before drafting an offer."} <Link className="underline" href={`/hr/recruitment/${id}#stage-3`}>Review Stage 3</Link></li>
            <li>Access · {canPrepareOffer && auth.permissions.has("offer.create") ? "You have draft Offer authority."
              : "Drafting needs Offer creation permission and an active hiring-team assignment or verified primary administrator authority."} <Link className="underline" href="/hr/admin/hiring-teams">Review hiring teams</Link></li>
            {mayDraftOffer && <li>Vacancy · {worksiteIssue ? worksiteIssue.message : eligiblePositions.length
              ? `${eligiblePositions.length} compatible positions for this vacancy.` : "Check position readiness and compatibility below."}</li>}
            {worksite && !worksiteIssue && <li>Draft · {usableWorksiteTimezone(worksite.timezone)
              ? "Contractual terms can be saved using the worksite time zone before activation rules are ready."
              : "The worksite needs a valid time zone to save contractual terms."}</li>}
            {offer && <li>Approval · {offer.status === "APPROVED" ? "The active Offer version is approved."
              : offer.status === "PENDING_APPROVAL" ? "The exact submitted version needs an authorized decision."
              : offer.status === "DRAFT" ? "Submit the draft for a decision on its exact version." : "See the Offer status below."}</li>}
            {issuanceIssue && <li>Issuance · {issuanceIssue}</li>}
            {startReadiness && <li>Activation policy · {startReadiness.message} {startReadiness.issue === "owner_missing" && auth.permissions.has("settings.manage")
              ? <Link className="underline" href="/hr/admin/settings#company-owner">Set up company owner authority</Link>
              : startReadiness.issue ? <Link className="underline" href="/hr/admin/locations">Review contractual worksites</Link> : null}</li>}
            <li>Final hiring · Review current candidate evidence and independent company and HR approvals in <Link className="underline" href={`/hr/recruitment/${id}/final-hiring`}>Final hiring</Link>.</li>
            <li>Employee activation · An accepted governed start and the remaining employee-readiness checks apply after conversion.</li>
          </ul>
        </aside>}
        {mayDraftOffer ? (
          !screeningComplete ? <p>Complete Stage 3 review before drafting an offer.</p>
            : worksiteIssue ? <p>{worksiteIssue.message} <Link className="underline" href="/hr/admin/vacancies">Manage vacancies</Link></p>
              : worksite ? <>
                <p className="text-sm text-slate-600">Contractual starts and expiry use the approved worksite timezone, {worksite.timezone}. A date-only draft records the calendar date. Issuance needs an approved activation snapshot.</p>
                {excludedPositions.length ? <details className="mt-3 rounded-xl border p-3 text-sm" open={!eligiblePositions.length}>
                  <summary className="cursor-pointer font-semibold">Why positions are unavailable for this vacancy</summary>
                  <p className="mt-2">Vacancy department: {vacancy?.department.name}. Compare placement and status in <Link className="underline" href="/hr/admin/positions">Manage positions</Link> and <Link className="underline" href="/hr/admin/vacancies">Manage vacancies</Link>.</p>
                  <ul className="mt-2 space-y-2">{excludedPositions.slice(0, 20).map(({ position, issues }) => (
                    <li key={position.id}>
                      <strong>{position.title} ({position.code})</strong>
                      <ul className="list-disc pl-5">{issues.map(issue => <li key={issue.message}>{issue.message}</li>)}</ul>
                    </li>
                  ))}</ul>
                  {excludedPositions.length > 20 ? <p className="mt-2">Showing the 20 most recently updated unavailable positions.</p> : null}
                </details> : !eligiblePositions.length ? <p className="mt-2 text-sm">There are no positions to evaluate for this vacancy. <Link className="underline" href="/hr/admin/positions">Manage positions</Link></p> : null}
                <OrganizationRecordForm action={createOfferWithStateAction} fields={draftFields}
                  submitLabel={offer ? "Create new immutable version" : "Create draft offer"}
                  className="mt-3 rounded-2xl border bg-white p-4 grid gap-2 sm:grid-cols-2" />
              </> : null
        ) : null}
        {offer ? <article className="mt-3 rounded-2xl border bg-white p-4">
          <strong>Status: {offer.status} · record v{offer.version}</strong>
          <p className="text-sm text-slate-600">Active version: {offer.activeVersion?.version ?? "none"} · accepted version: {offer.acceptedVersion?.version ?? "none"}</p>
          <ul className="mt-2 text-sm">{offer.versions.map((version) => <li key={version.id}>v{version.version} · {version.positionTitle} · {version.currency} {version.salary.toString()} · start {formatEmploymentStart(version)} · expires {formatInterviewTime(version.expiresAt, version.startTimezone ?? "UTC")}</li>)}</ul>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            {openApplication && canPrepareOffer && screeningComplete && application.currentStageOrder === 4 && offer.status === "DRAFT" && auth.permissions.has("offer.submit") ? <OfferAction applicationId={application.id} offerId={offer.id} version={offer.version} operation="SUBMIT" labelText="Submit for approval" /> : null}
            {openApplication && offer.status === "PENDING_APPROVAL" && canApproveOffer ? <OfferAction applicationId={application.id} offerId={offer.id} version={offer.version} operation="APPROVE" labelText="Approve exact version" /> : null}
            {openApplication && offer.status === "PENDING_APPROVAL" && canApproveOffer ? <OfferAction applicationId={application.id} offerId={offer.id} version={offer.version} operation="REJECT" labelText="Decline internally — notify hiring team" /> : null}
            {openApplication && canPrepareOffer && screeningComplete && application.currentStageOrder === 4 && offer.status === "APPROVED" && auth.permissions.has("offer.issue") ? <OfferAction applicationId={application.id} offerId={offer.id} version={offer.version} operation="ISSUE" labelText="Issue offer" /> : null}
          </div>
          {offer.status === "PENDING_APPROVAL" && decidingOwnOffer && !primary && <p>A different authorized reviewer must decide this offer version.</p>}
          {offer.status === "REJECTED" ? <p className="mt-3 text-sm">An authorized reviewer declined this recommendation internally. The hiring team must select Rejected in the application transition control to notify the applicant. No rejection email was sent to the applicant by this offer decision.</p> : null}
          {offer.approvals.filter(decision => decision.decision === "REJECTED").map(decision => <p className="mt-2 text-sm" key={decision.id}>Internal decision: {decision.comments}</p>)}
        </article> : null}
      </div>
    </section>

      <details id="case-actions" className="rounded-2xl border bg-white p-5">
        <summary className="cursor-pointer text-lg font-bold">Case actions</summary>
        {canRepair ?
          <WorkflowActionForm actionName="reconcileStages" submitLabel="Reconcile historical stage approvals">
            <input type="hidden" name="applicationId" value={application.id} />
            <input type="hidden" name="expectedVersion" value={application.version} />
            <p>This record has approval evidence ahead of its recruitment status. Reconcile it from the recorded approvals.</p>
          </WorkflowActionForm> : null}
        <div className="mt-4 space-y-4">
          {!application.deletedAt && !["Rejected", "Withdrawn", "Hired"].includes(application.status) && recruitmentTransitionMaps.application[current].map((to) => {
            const permission = transitionPermissionForView[to as keyof typeof transitionPermissionForView];
            if (!permission || !auth.permissions.has(permission)) return null;
            return <WorkflowActionForm actionName="transition" submitLabel={label(to)} key={to}>
              <input type="hidden" name="applicationId" value={application.id} />
              <input type="hidden" name="expectedVersion" value={application.version} />
              <input type="hidden" name="to" value={to} />
              <input className="input w-full" name="reason" minLength={3} placeholder={`Reason for ${label(to).toLowerCase()}`} required />
            </WorkflowActionForm>;
          })}
        </div>
      </details>

    <section className="grid gap-5 xl:grid-cols-2">
      <div><h2 className="text-xl font-bold">Immutable stage history</h2>{history.map((item) => <article className="mt-3 rounded-2xl border bg-white p-4" key={item.id}><strong>{label(item.newState)}</strong><p className="text-sm text-slate-600">{item.createdAt.toLocaleString()} · {item.reason}</p></article>)}</div>
      <div><h2 className="text-xl font-bold">Permitted audit summary</h2>{audits.map((item) => <article className="mt-3 rounded-2xl border bg-white p-4" key={item.id}><strong>{item.action}</strong><p className="text-sm text-slate-600">{item.createdAt.toLocaleString()} · correlation {item.correlationId ?? "not recorded"}</p></article>)}</div>
    </section>
    <WorkflowExceptions applicationId={application.id} organizationId={organizationId} actorUserId={auth.user.id}
      stage={application.currentStageOrder} status={application.status} acceptedVersionId={offer?.acceptedVersionId ?? null} progress={progress} />
  </main>;
}

function Info({ name, value }: { name: string; value: string }) {
  return <div><dt className="text-sm text-slate-500">{name}</dt><dd className="break-words">{value}</dd></div>;
}

function HiddenInterview({ applicationId, interviewId, version, action }: { applicationId: string; interviewId: string; version: number; action: string }) {
  return <><input type="hidden" name="applicationId" value={applicationId} /><input type="hidden" name="interviewId" value={interviewId} /><input type="hidden" name="expectedVersion" value={version} /><input type="hidden" name="action" value={action} /></>;
}

function OfferAction({ applicationId, offerId, version, operation, labelText }: { applicationId: string; offerId: string; version: number; operation: string; labelText: string }) {
  return <WorkflowActionForm actionName="manageOffer" submitLabel={labelText}>
    <input type="hidden" name="applicationId" value={applicationId} /><input type="hidden" name="offerId" value={offerId} /><input type="hidden" name="expectedVersion" value={version} /><input type="hidden" name="operation" value={operation} />
    <input className="input w-full" name="reason" placeholder="Required reason or comments" required />
  </WorkflowActionForm>;
}

const transitionPermissionForView = {
  UNDER_REVIEW: "application.review",
  INFORMATION_REQUESTED: "application.request_information",
  SHORTLISTED: "application.shortlist",
  ON_HOLD: "application.hold",
  REJECTED: "application.reject",
  INTERVIEW_PENDING: "interview.schedule",
  ASSESSMENT_PENDING: "assessment.create",
  FINAL_REVIEW: "application.review",
  OFFER_DRAFT: "offer.create",
  WITHDRAWN: "application.review",
} as const;
