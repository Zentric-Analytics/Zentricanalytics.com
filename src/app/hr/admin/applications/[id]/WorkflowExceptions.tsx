import { prisma } from "@/lib/prisma";
import { formatEmploymentStart } from "@/lib/hr/recruitment/employment-start";
import type { screeningProgress } from "@/lib/hr/recruitment/screening-progress";
import { WorkflowActionForm } from "./WorkflowActionForm";

const categories = { START: "Employment start", COMPENSATION: "Base compensation", WORK_MODE: "Work mode", OTHER_TERMS: "Other contract terms" };

export async function WorkflowExceptions({ applicationId, organizationId, actorUserId, stage, status, acceptedVersionId, progress }: {
  applicationId: string; organizationId: string; actorUserId: string; stage: number; status: string;
  acceptedVersionId: string | null; progress: Awaited<ReturnType<typeof screeningProgress>>;
}) {
  const now = new Date();
  const owner = await prisma.hrFinalHiringOwner.findUnique({ where: { organizationId } });
  const policyScope = {
    organizationId, ownerUserId: owner?.userId ?? "", ownerRevision: owner?.revision ?? -1,
    revokedAt: null, effectiveFrom: { lte: now }, expiresAt: { gt: now },
  };
  const [waiverPolicies, amendmentPolicies, notes, amendments] = await Promise.all([
    prisma.hrRecruitmentScreeningWaiverPolicy.findMany({ where: policyScope, orderBy: { conditionCode: "asc" } }),
    prisma.hrRecruitmentOfferAmendmentPolicy.findMany({ where: policyScope }),
    prisma.adminNote.findMany({ where: { applicationId }, orderBy: { createdAt: "desc" }, select: { id: true, createdAt: true }, take: 50 }),
    prisma.hrRecruitmentOfferAmendment.findMany({
      where: { applicationId, organizationId }, orderBy: { createdAt: "desc" }, take: 20,
    }),
  ]);
  const proposals = await prisma.hrRecruitmentOfferVersion.findMany({
    where: { id: { in: amendments.map(amendment => amendment.proposedOfferVersionId) }, offer: { applicationId, organizationId } },
  });
  const canAmend = Boolean(acceptedVersionId && stage >= 5 && status !== "Hired" && status !== "Withdrawn" && status !== "Rejected");
  const unresolved = [
    ...progress.interviewReplacements.map(row => ({ ...row, kind: "INTERVIEW" })),
    ...progress.assessmentReplacements.map(row => ({ ...row, kind: "ASSESSMENT" })),
  ];
  return <section className="space-y-5 rounded-2xl border bg-white p-5">
    <div>
      <h2 className="text-xl font-bold">Screening exceptions</h2>
      {progress.waivers.length ? <ul className="mt-2 space-y-1 text-sm">
        {progress.waivers.map(waiver => <li key={`${waiver.activityKind}:${waiver.activityId}`}>
          {waiver.activityKind} · {waiver.activityId} · {waiver.status === "PENDING" ? "Awaiting replacement or waiver" : waiver.status}
        </li>)}
      </ul> : <p className="text-sm">No unresolved cancelled activities or active waivers.</p>}
      {stage === 3 && unresolved.map(activity => {
        const eligible = waiverPolicies.filter(policy => policy.activityKind === activity.kind &&
          (policy.authorizedActorId ?? policy.ownerUserId) === actorUserId);
        return <div className="mt-3 rounded-lg border p-3" key={`${activity.kind}:${activity.id}`}>
          <h3 className="font-semibold">{activity.kind} {activity.id}</h3>
          {eligible.length && notes.length ? <WorkflowActionForm actionName="screenWaiver" submitLabel="Record waiver decision">
            <input type="hidden" name="applicationId" value={applicationId} />
            <input type="hidden" name="activityKind" value={activity.kind} />
            <input type="hidden" name="activityId" value={activity.id} />
            <input type="hidden" name="expectedVersion" value={activity.version} />
            <label className="grid gap-1">Owner-approved waiver condition<select className="input" name="policyId" required><option value="">Select a condition</option>
              {eligible.map(policy => <option value={policy.id} key={policy.id}>{policy.conditionCode}</option>)}
            </select></label>
            <label className="grid gap-1">Internal evidence note<select className="input" name="evidenceNoteId" required><option value="">Select a supporting case note</option>
              {notes.map(note => <option value={note.id} key={note.id}>{note.createdAt.toISOString()} · {note.id}</option>)}
            </select></label>
            <label className="grid gap-1">Decision<select className="input" name="outcome" required><option value="APPROVED">Approve waiver</option><option value="REJECTED">Reject waiver</option></select></label>
            <label className="grid gap-1">Internal reason<textarea className="input min-h-24" name="reason" maxLength={1000} required /></label>
          </WorkflowActionForm> : <p className="text-sm">Use an authorized replacement or obtain the approved waiver policy and supporting case evidence.</p>}
        </div>;
      })}
    </div>
    <div>
      <h2 className="text-xl font-bold">Employment offer amendments</h2>
      <p className="text-sm">The accepted terms stay in force until the candidate accepts an independently approved amendment.</p>
      {canAmend && amendmentPolicies.filter(policy => (policy.permittedAuthorId ?? policy.ownerUserId) === actorUserId).map(policy => {
        const category = policy.category as keyof typeof categories;
        if (!categories[category]) return null;
        return <details className="mt-3 rounded-lg border p-3" key={policy.id}>
          <summary>Propose an amendment to {categories[category].toLowerCase()}</summary>
          <WorkflowActionForm actionName="draftAmendment" submitLabel="Save immutable proposed version">
            <input type="hidden" name="applicationId" value={applicationId} />
            <input type="hidden" name="baseOfferVersionId" value={acceptedVersionId!} />
            <input type="hidden" name="category" value={category} />
            {category === "START" ? <>
              <label className="grid gap-1">Start type<select className="input" name="startKind"><option value="DATE_ONLY">Date only</option><option value="DATE_TIME">Date and local time</option></select></label>
              <label className="grid gap-1">New worksite date<input className="input" name="startDate" type="date" required /></label>
              <label className="grid gap-1">Local time for date-and-time starts<input className="input" name="startTime" type="time" /></label>
            </> : null}
            {category === "COMPENSATION" ? <>
              <label className="grid gap-1">New base pay<input className="input" name="salary" type="number" min="0.01" step="0.01" required /></label>
              <label className="grid gap-1">Currency<input className="input" name="currency" minLength={3} maxLength={3} required /></label>
            </> : null}
            {category === "WORK_MODE" ? <label className="grid gap-1">New work mode<select className="input" name="workMode">
              <option value="ONSITE">On-site</option><option value="HYBRID">Hybrid</option><option value="REMOTE">Remote</option>
            </select></label> : null}
            {category === "OTHER_TERMS" ? <label className="grid gap-1">Revised applicant-visible terms<textarea className="input" name="text" maxLength={5000} required /></label> : null}
            <label className="grid gap-1">Candidate response deadline in UTC<input className="input" name="expiresAt" type="datetime-local" required /></label>
            <label className="grid gap-1">Candidate-visible summary<textarea className="input" name="candidateSummary" maxLength={1000} required /></label>
            <label className="grid gap-1">Internal reason<textarea className="input" name="internalReason" maxLength={1000} required /></label>
          </WorkflowActionForm>
        </details>;
      })}
      {!amendmentPolicies.length && canAmend ? <p className="text-sm">Amendment drafting requires an owner-approved category and named actors.</p> : null}
      <ul className="mt-3 space-y-3">
        {amendments.map(amendment => {
          const proposal = proposals.find(version => version.id === amendment.proposedOfferVersionId);
          const policy = amendmentPolicies.find(row => row.id === amendment.policyId);
          const act = proposal && proposal.expiresAt > now && policy && canAmend;
          const author = actorUserId === amendment.draftedById && actorUserId === (policy?.permittedAuthorId ?? policy?.ownerUserId);
          const reviewer = actorUserId !== amendment.draftedById && actorUserId === (policy?.permittedReviewerId ?? policy?.ownerUserId);
          const operation = !act ? [] : author && amendment.status === "DRAFT" ? ["SUBMIT"] :
            reviewer && amendment.status === "PENDING_APPROVAL" ? ["APPROVE", "REJECT"] : author && amendment.status === "APPROVED" ? ["ISSUE"] : [];
          const displayStatus = proposal && proposal.expiresAt <= now && ["DRAFT", "PENDING_APPROVAL", "APPROVED", "ISSUED"].includes(amendment.status) ? "EXPIRED" : amendment.status;
          return <li key={amendment.id} className="rounded-lg border p-3 text-sm">
            <p>{categories[amendment.category as keyof typeof categories]} · v{proposal?.version} · {displayStatus}</p>
            {proposal ? <p>{formatEmploymentStart(proposal)} · {proposal.currency} {proposal.salary.toString()} · {proposal.workMode} · deadline {proposal.expiresAt.toISOString()}</p> : null}
            <p className="whitespace-pre-wrap">{amendment.candidateSummary}</p>
            {operation.map(op => <WorkflowActionForm key={op} actionName="reviewAmendment" submitLabel={`${op[0]}${op.slice(1).toLowerCase()} amendment`}>
              <input type="hidden" name="applicationId" value={applicationId} /><input type="hidden" name="operation" value={op} />
              <input type="hidden" name="amendmentId" value={amendment.id} /><input type="hidden" name="expectedVersion" value={amendment.version} />
            </WorkflowActionForm>)}
          </li>;
        })}
      </ul>
    </div>
  </section>;
}
