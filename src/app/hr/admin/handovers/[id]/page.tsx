import { formatEmploymentStart } from "@/lib/hr/recruitment/employment-start";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/hr/permissions/authorize";
import { assertNamedHrHandoverAccess, evaluateHandoverEligibility } from "@/lib/hr/recruitment/handover";
import { applicantDocumentInspectionReadiness } from "@/lib/hr/recruitment/document-inspection";
import { documentInspectionIssueResolution, documentInspectionIssueMessage, type DocumentInspectionIssue } from "@/lib/hr/recruitment/document-inspection-readiness";
import { recruitmentTransitionMaps, type HandoverStatus } from "@/lib/hr/recruitment/states";
import { prisma } from "@/lib/prisma";
import { HandoverActionForm } from "./HandoverActionForm";

const label = (value: string) => ({
  PENDING_SUBMISSION: "Evidence requested",
  SUBMITTED: "Submitted and awaiting review",
  UNDER_REVIEW: "Under review",
  VERIFIED: "Verified",
  REJECTED: "Correction required",
  NOT_STARTED: "Not started",
}[value] ?? value.replaceAll("_", " "));

export default async function HandoverPage({ params }: { params: Promise<{ id: string }> }) {
  const auth = await requirePermission("handover.view");
  const { id } = await params;
  const organizationId = auth.user.organizationId;
  const handover = await prisma.hrRecruitmentHandover.findFirst({
    where: { id, organizationId },
    include: {
      offerAcceptance: { include: { offer: { include: { acceptedVersion: true } } } },
      requirements: true,
      documentReviews: true,
      conversion: true,
    },
  });
  if (!handover) notFound();
  const governedEntityIds = [handover.id, ...handover.requirements.map((item) => item.id), ...handover.documentReviews.map((item) => item.id)];
  const [application, definitions, users, eligibility, audits, inspections] = await Promise.all([
    prisma.jobApplication.findFirst({ where: { id: handover.applicationId, organizationId }, include: { applicant: true, documents: true } }),
    prisma.hrRecruitmentRequirementDefinition.findMany({ where: { organizationId } }),
    prisma.hrUser.findMany({ where: { organizationId, status: "ACTIVE" }, orderBy: { email: "asc" } }),
    prisma.$transaction((tx) => evaluateHandoverEligibility(tx, organizationId, handover.id)),
    prisma.hrAuditEvent.findMany({ where: { organizationId, entityId: { in: governedEntityIds } }, orderBy: { createdAt: "desc" }, take: 50 }),
    prisma.hrRecruitmentDocumentInspection.findMany({ where: { organizationId, handoverId: id, actorUserId: auth.user.id } }),
  ]);
  if (!application) notFound();
  let canReviewHandover = false;
  try {
    await prisma.$transaction((tx) => assertNamedHrHandoverAccess(tx, { organizationId, handoverId: handover.id, actorUserId: auth.user.id }));
    canReviewHandover = true;
  } catch {
    canReviewHandover = false;
  }
  const vacancy = application.vacancyId ? await prisma.hrVacancy.findFirst({ where: { id: application.vacancyId, organizationId }, select: { createdById: true } }) : null;
  const inspectionReadiness = await Promise.all(application.documents.map(async (document) => {
    const review = handover.documentReviews.find((item) => item.uploadedDocumentId === document.id && item.reviewScope === "HR");
    const version = review?.documentVersion ?? 1;
    const readiness = await prisma.$transaction((tx) => applicantDocumentInspectionReadiness(tx, {
      organizationId, handoverId: handover.id, uploadedDocumentId: document.id, documentVersion: version, actorUserId: auth.user.id,
    }));
    return [document.id, readiness] as const;
  }));
  const inspectionByDocument = new Map(inspectionReadiness);
  const canReassign = vacancy?.createdById === auth.user.id || (auth.user.isPrimaryAdmin && auth.roles.includes("ADMIN"));
  const accepted = handover.offerAcceptance.offer.acceptedVersion;
  const current = handover.status as HandoverStatus;
  const renderBlocker = (blocker: string) => {
    const documentMatch = /^document:([^:]+):(.+)$/.exec(blocker);
    if (documentMatch) {
      const document = application.documents.find((item) => item.id === documentMatch[1]);
      return <li key={blocker}>{document?.kind ?? "A submitted document"} needs an HR decision ({label(documentMatch[2])}). <Link className="font-semibold underline" href="#documents">Open document review controls</Link>.</li>;
    }
    const known: Record<string, { text: string; href: string; link: string }> = {
      handover_not_approved: { text: "The HR handover still needs its authorized review and approval.", href: "#handover-controls", link: "Open handover controls" },
      accepted_offer_invalid: { text: "A current accepted offer is required.", href: `/hr/recruitment/${application.id}`, link: "Open recruitment record" },
      employment_details_incomplete: { text: "The accepted offer is missing required employment details.", href: `/hr/recruitment/${application.id}`, link: "Review the accepted offer" },
      employee_already_linked: { text: "This handover is already linked to an employee record.", href: `/hr/recruitment/${application.id}/access`, link: "Open employee access" },
      required_approvals_missing: { text: "One or more required approvals are still outstanding.", href: `/hr/recruitment/${application.id}`, link: "Review recruitment approvals" },
    };
    const item = known[blocker];
    return <li key={blocker}>{item ? <>{item.text} <Link className="font-semibold underline" href={item.href}>{item.link}</Link>.</> : blocker === "Current case-specific identity and employment eligibility evidence is unresolved." ? <>{blocker} <Link className="font-semibold underline" href={`/hr/recruitment/${application.id}#stage-2`}>Review identity and eligibility pathways</Link>.</> : "A required handover item remains unresolved. Open the relevant requirement and document controls below."}</li>;
  };
  return <main className="space-y-7">
    <header><p className="text-sm font-bold uppercase tracking-widest text-teal-700">HR handover</p><h1 className="mt-2 text-3xl font-bold">{application.applicant.fullName}</h1><p className="mt-2 text-slate-600">{application.applicant.applicantNumber} · {application.applicationReference} · {label(handover.status)} · v{handover.version}</p></header>
    <section className={`rounded-2xl border p-5 ${handover.conversion || eligibility.eligible ? "border-emerald-300 bg-emerald-50" : "border-amber-300 bg-amber-50"}`}>
      <h2 className="text-xl font-bold">{handover.conversion ? "Pre-hire conversion: COMPLETED" : `Pre-hire eligibility: ${eligibility.eligible ? "ELIGIBLE" : "BLOCKED"}`}</h2>
      {handover.conversion ? <p className="mt-2 text-sm">This handover is linked to its employee record.</p> : eligibility.blockers.length ? <ul className="mt-2 list-disc pl-5 text-sm">{eligibility.blockers.map(renderBlocker)}</ul> : <p className="mt-2 text-sm">All current conversion gates pass.</p>}
    </section>
    <div className="grid gap-5 xl:grid-cols-2">
      <section className="rounded-2xl border bg-white p-5"><h2 className="text-xl font-bold">Accepted exact offer</h2>{accepted ? <dl className="mt-3 grid gap-2 sm:grid-cols-2"><Info name="Version" value={`v${accepted.version}`} /><Info name="Role" value={accepted.positionTitle} />{accepted.employerName && <Info name="Employer" value={accepted.employerName} />}<Info name="Start date" value={formatEmploymentStart(accepted)} /><Info name="Compensation" value={`${accepted.currency} ${accepted.salary.toString()} ${accepted.payFrequency}`} /></dl> : <p>Accepted version missing.</p>}</section>
      <section id="handover-controls" className="rounded-2xl border bg-white p-5"><h2 className="text-xl font-bold">Handover controls</h2><div className="mt-3 space-y-3">
        {!canReviewHandover ? <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">This page is read-only for your current access. The currently assigned Stage 6 HR reviewer needs the matching role and permission. Ask the vacancy creator or primary administrator to review the assignment in <Link className="font-semibold underline" href="/hr/admin/vacancies">vacancy management</Link>.</p> : null}
        {recruitmentTransitionMaps.handover[current].filter((to) => canReviewHandover && to !== "CONVERTED_TO_PRE_HIRE" && auth.permissions.has(to === "APPROVED" ? "handover.approve" : to === "CANCELLED" ? "handover.cancel" : to === "RETURNED_TO_HIRING_TEAM" ? "handover.return" : to === "INFORMATION_REQUESTED" ? "handover.request_information" : "handover.review")).map((to) => <HandoverActionForm label={label(to)} key={to}>
          <input type="hidden" name="operation" value="TRANSITION" /><input type="hidden" name="handoverId" value={handover.id} /><input type="hidden" name="expectedVersion" value={handover.version} /><input type="hidden" name="to" value={to} /><input className="input w-full" name="reason" minLength={3} maxLength={1000} placeholder="Required reason" required />
        </HandoverActionForm>)}
        {canReassign ? <HandoverActionForm label="Reassign HR owner"><input type="hidden" name="operation" value="REASSIGN" /><input type="hidden" name="handoverId" value={handover.id} /><input type="hidden" name="expectedVersion" value={handover.version} /><select className="input w-full" name="ownerUserId" aria-label="Active HR owner" required><option value="">Active HR owner</option>{users.map((user) => <option value={user.id} key={user.id}>{user.email}</option>)}</select><input className="input w-full" name="reason" minLength={3} maxLength={1000} placeholder="Reassignment reason" required /></HandoverActionForm> : null}
        {!handover.conversion && <p className="mt-3 text-sm">Complete the linked recruitment stages and eligibility checks. The primary administrator records the conversion at Stage 8.</p>}
        {handover.conversion ? <Link className="font-bold text-teal-700" href={`/hr/recruitment/${application.id}/access`}>Manage employee access</Link> : null}
      </div></section>
    </div>
    <section id="requirements"><h2 className="text-xl font-bold">Blocking requirements</h2><div className="mt-3 grid gap-3 xl:grid-cols-2">{handover.requirements.map((requirement) => {
      const definition = definitions.find((item) => item.id === requirement.definitionId);
      if (definition?.key !== "IDENTITY" && definition?.key !== "RIGHT_TO_WORK") return null;
      const evidenceOptions = handover.documentReviews.filter((row) => row.reviewScope === "HR" && row.status === "VERIFIED" && !row.replacedById && row.inspectionId && row.reviewedById === auth.user.id);
      const evidence = requirement.evidence && typeof requirement.evidence === "object" && !Array.isArray(requirement.evidence) ? requirement.evidence as Record<string, unknown> : {};
      const candidateInstructions = typeof evidence.candidateInstructions === "string" ? evidence.candidateInstructions : "";
      return <article className="rounded-2xl border bg-white p-4" key={requirement.id}><strong>{definition?.name ?? requirement.definitionId}</strong><p className="text-sm text-slate-600">{requirement.blocking ? "Blocking" : "Non-blocking"} · {label(requirement.status)} · v{requirement.version}{requirement.expiresAt ? ` · expires ${requirement.expiresAt.toLocaleDateString()}` : ""}</p>
        {definition.key === "RIGHT_TO_WORK" && candidateInstructions ? <p className="mt-2 whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-sm"><strong>Candidate-facing instructions:</strong> {candidateInstructions}</p> : null}
        {definition.key === "IDENTITY" ? <p className="mt-2 text-sm">Stage 2 remains authoritative for identity decisions. <Link className="font-semibold text-teal-700 underline" href={`/hr/recruitment/${application.id}#stage-2`}>Open Stage 2 identity review</Link>.</p> : <p className="mt-2 text-sm">Employment eligibility must be decided separately from identity. Use case-specific approved requirements; do not infer eligibility from nationality or ID type.</p>}
        {canReviewHandover && auth.permissions.has("handover.review") ? <HandoverActionForm label="Update requirement" requirement={definition.key as "IDENTITY" | "RIGHT_TO_WORK"}
          evidenceOptions={evidenceOptions.map((row) => <option key={row.id} value={row.id}>{application.documents.find((doc) => doc.id === row.uploadedDocumentId)?.kind ?? "Document"} · exact version {row.documentVersion}</option>)}>
          <input type="hidden" name="operation" value="REQUIREMENT" />
          <input type="hidden" name="handoverId" value={handover.id} />
          <input type="hidden" name="requirementId" value={requirement.id} />
          <input type="hidden" name="expectedVersion" value={requirement.version} />
        </HandoverActionForm> : null}
        {definition.key === "RIGHT_TO_WORK" && !evidenceOptions.length ? <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">No eligible evidence is selectable yet. Open the current document below, complete exact-version inspection, then record a VERIFIED document decision as the same authorized reviewer. If no suitable document exists, request case-specific evidence with candidate-facing instructions.</p> : null}
        {definition.key === "IDENTITY" && !evidenceOptions.length ? <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">Identity decisions are made only in Stage 2. Open the Stage 2 review above, inspect the exact current identity file, and record a qualified reviewer decision there.</p> : null}
      </article>;
    })}</div></section>
    <section id="documents"><h2 className="text-xl font-bold">Documents and exact review decisions</h2><div className="mt-3 grid gap-3 xl:grid-cols-2">{application.documents.map((document) => {
      const review = handover.documentReviews.find((item) => item.uploadedDocumentId === document.id && item.reviewScope === "HR");
      const version = review?.documentVersion ?? 1;
      const inspection = inspections.find((item) => item.uploadedDocumentId === document.id && item.documentVersion === version);
      const readiness = inspectionByDocument.get(document.id);
      const canInspect = readiness?.status === "READY" && !review?.replacedById;
      return <article className="rounded-2xl border bg-white p-4" key={document.id}><strong>{document.kind}: {document.fileName}</strong>
        <p className="text-sm text-slate-600">{document.mimeType} · {document.sizeBytes} bytes · version {version} · {label(document.scanStatus)} · {review?.replacedById ? "SUPERSEDED" : review?.status ?? "PENDING"}</p>
        {canInspect ? <a className="font-semibold text-teal-700" href={`/api/admin/applications/${application.id}/uploads/${document.id}?inspectionHandoverId=${handover.id}&documentVersion=${version}`} target="_blank" rel="noreferrer">Open exact version for inspection</a> : readiness && readiness.status !== "READY" ? <p className="mt-2 text-sm text-amber-800"><strong>{documentInspectionIssueMessage(readiness.status as DocumentInspectionIssue)}</strong> {documentInspectionIssueResolution(readiness.status as DocumentInspectionIssue)}</p> : null}
        {canInspect && inspection && !inspection.confirmedAt ? <HandoverActionForm label="Confirm inspection"><input type="hidden" name="operation" value="INSPECT" /><input type="hidden" name="handoverId" value={handover.id} /><input type="hidden" name="uploadedDocumentId" value={document.id} /><input type="hidden" name="documentVersion" value={version} /><label><input type="checkbox" name="confirmation" required /> I inspected this exact version.</label></HandoverActionForm> : null}
        {!review?.replacedById && canReviewHandover && (auth.permissions.has("document.verify") || auth.permissions.has("document.reject") || auth.permissions.has("document.request_replacement")) ? <HandoverActionForm label="Record document decision"><input type="hidden" name="operation" value="DOCUMENT" /><input type="hidden" name="handoverId" value={handover.id} /><input type="hidden" name="uploadedDocumentId" value={document.id} /><input type="hidden" name="documentVersion" value={version} /><select className="input w-full" name="decision" aria-label="Document decision">{canInspect && inspection?.confirmedAt && auth.permissions.has("document.verify") ? <option>VERIFIED</option> : null}{auth.permissions.has("document.reject") ? <option>REJECTED</option> : null}{auth.permissions.has("document.request_replacement") ? <option>REPLACEMENT_REQUESTED</option> : null}</select><input className="input w-full" name="reason" minLength={3} maxLength={1000} placeholder="Case-specific decision reason" required /></HandoverActionForm> : null}
      </article>;
    })}</div></section>
    <section><h2 className="text-xl font-bold">Governance history</h2>{audits.map((audit) => <article className="mt-2 rounded-xl border bg-white p-3" key={audit.id}><strong>{audit.action}</strong><p className="text-sm text-slate-600">{audit.createdAt.toLocaleString()} · correlation {audit.correlationId ?? "not recorded"}</p></article>)}</section>
  </main>;
}

function Info({ name, value }: { name: string; value: string }) { return <div><dt className="text-sm text-slate-500">{name}</dt><dd>{value}</dd></div>; }
