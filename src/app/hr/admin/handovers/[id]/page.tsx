import { formatEmploymentStart } from "@/lib/hr/recruitment/employment-start";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/hr/permissions/authorize";
import { evaluateHandoverEligibility } from "@/lib/hr/recruitment/handover";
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
  const accepted = handover.offerAcceptance.offer.acceptedVersion;
  const current = handover.status as HandoverStatus;
  return <main className="space-y-7">
    <header><p className="text-sm font-bold uppercase tracking-widest text-teal-700">HR handover</p><h1 className="mt-2 text-3xl font-bold">{application.applicant.fullName}</h1><p className="mt-2 text-slate-600">{application.applicant.applicantNumber} · {application.applicationReference} · {label(handover.status)} · v{handover.version}</p></header>
    <section className={`rounded-2xl border p-5 ${handover.conversion || eligibility.eligible ? "border-emerald-300 bg-emerald-50" : "border-amber-300 bg-amber-50"}`}>
      <h2 className="text-xl font-bold">{handover.conversion ? "Pre-hire conversion: COMPLETED" : `Pre-hire eligibility: ${eligibility.eligible ? "ELIGIBLE" : "BLOCKED"}`}</h2>
      {handover.conversion ? <p className="mt-2 text-sm">This handover is linked to its employee record.</p> : eligibility.blockers.length ? <ul className="mt-2 list-disc pl-5 text-sm">{eligibility.blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}</ul> : <p className="mt-2 text-sm">All current conversion gates pass.</p>}
    </section>
    <div className="grid gap-5 xl:grid-cols-2">
      <section className="rounded-2xl border bg-white p-5"><h2 className="text-xl font-bold">Accepted exact offer</h2>{accepted ? <dl className="mt-3 grid gap-2 sm:grid-cols-2"><Info name="Version" value={`v${accepted.version}`} /><Info name="Role" value={accepted.positionTitle} />{accepted.employerName && <Info name="Employer" value={accepted.employerName} />}<Info name="Start date" value={formatEmploymentStart(accepted)} /><Info name="Compensation" value={`${accepted.currency} ${accepted.salary.toString()} ${accepted.payFrequency}`} /></dl> : <p>Accepted version missing.</p>}</section>
      <section className="rounded-2xl border bg-white p-5"><h2 className="text-xl font-bold">Handover controls</h2><div className="mt-3 space-y-3">
        {recruitmentTransitionMaps.handover[current].filter((to) => to !== "CONVERTED_TO_PRE_HIRE").map((to) => <HandoverActionForm label={label(to)} key={to}>
          <input type="hidden" name="operation" value="TRANSITION" /><input type="hidden" name="handoverId" value={handover.id} /><input type="hidden" name="expectedVersion" value={handover.version} /><input type="hidden" name="to" value={to} /><input className="input w-full" name="reason" minLength={3} maxLength={1000} placeholder="Required reason" required />
        </HandoverActionForm>)}
        <HandoverActionForm label="Reassign HR owner"><input type="hidden" name="operation" value="REASSIGN" /><input type="hidden" name="handoverId" value={handover.id} /><input type="hidden" name="expectedVersion" value={handover.version} /><select className="input w-full" name="ownerUserId" aria-label="Active HR owner" required><option value="">Active HR owner</option>{users.map((user) => <option value={user.id} key={user.id}>{user.email}</option>)}</select><input className="input w-full" name="reason" minLength={3} maxLength={1000} placeholder="Reassignment reason" required /></HandoverActionForm>
        {!handover.conversion && <p className="mt-3 text-sm">Complete the linked recruitment stages and eligibility checks. The primary administrator records the conversion at Stage 8.</p>}
        {handover.conversion ? <Link className="font-bold text-teal-700" href={`/hr/recruitment/${application.id}/access`}>Manage employee access</Link> : null}
      </div></section>
    </div>
    <section><h2 className="text-xl font-bold">Blocking requirements</h2><div className="mt-3 grid gap-3 xl:grid-cols-2">{handover.requirements.map((requirement) => {
      const definition = definitions.find((item) => item.id === requirement.definitionId);
      if (definition?.key !== "IDENTITY" && definition?.key !== "RIGHT_TO_WORK") return null;
      const evidenceOptions = handover.documentReviews.filter((row) => row.reviewScope === "HR" && row.status === "VERIFIED" && !row.replacedById && row.inspectionId && row.reviewedById === auth.user.id);
      const evidence = requirement.evidence && typeof requirement.evidence === "object" && !Array.isArray(requirement.evidence) ? requirement.evidence as Record<string, unknown> : {};
      const candidateInstructions = typeof evidence.candidateInstructions === "string" ? evidence.candidateInstructions : "";
      return <article className="rounded-2xl border bg-white p-4" key={requirement.id}><strong>{definition?.name ?? requirement.definitionId}</strong><p className="text-sm text-slate-600">{requirement.blocking ? "Blocking" : "Non-blocking"} · {label(requirement.status)} · v{requirement.version}{requirement.expiresAt ? ` · expires ${requirement.expiresAt.toLocaleDateString()}` : ""}</p>
        {definition.key === "RIGHT_TO_WORK" && candidateInstructions ? <p className="mt-2 whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-sm"><strong>Candidate-facing instructions:</strong> {candidateInstructions}</p> : null}
        {definition.key === "IDENTITY" ? <p className="mt-2 text-sm">Stage 2 remains authoritative for identity decisions. <Link className="font-semibold text-teal-700 underline" href={`/hr/recruitment/${application.id}#stage-2`}>Open Stage 2 identity review</Link>.</p> : <p className="mt-2 text-sm">Employment eligibility must be decided separately from identity. Use case-specific approved requirements; do not infer eligibility from nationality or ID type.</p>}
        <HandoverActionForm label="Update requirement" requirement={definition.key as "IDENTITY" | "RIGHT_TO_WORK"}
          evidenceOptions={evidenceOptions.map((row) => <option key={row.id} value={row.id}>{application.documents.find((doc) => doc.id === row.uploadedDocumentId)?.kind ?? "Document"} · exact version {row.documentVersion}</option>)}>
          <input type="hidden" name="operation" value="REQUIREMENT" />
          <input type="hidden" name="handoverId" value={handover.id} />
          <input type="hidden" name="requirementId" value={requirement.id} />
          <input type="hidden" name="expectedVersion" value={requirement.version} />
        </HandoverActionForm>
        {definition.key === "RIGHT_TO_WORK" && !evidenceOptions.length ? <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">No eligible evidence is selectable yet. Open the current document below, complete exact-version inspection, then record a VERIFIED document decision as the same authorized reviewer. If no suitable document exists, request case-specific evidence with candidate-facing instructions.</p> : null}
        {definition.key === "IDENTITY" && !evidenceOptions.length ? <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">Identity decisions are made only in Stage 2. Open the Stage 2 review above, inspect the exact current identity file, and record a qualified reviewer decision there.</p> : null}
      </article>;
    })}</div></section>
    <section><h2 className="text-xl font-bold">Documents and exact review decisions</h2><div className="mt-3 grid gap-3 xl:grid-cols-2">{application.documents.map((document) => {
      const review = handover.documentReviews.find((item) => item.uploadedDocumentId === document.id && item.reviewScope === "HR");
      const version = review?.documentVersion ?? 1;
      const inspection = inspections.find((item) => item.uploadedDocumentId === document.id && item.documentVersion === version);
      const canInspect = auth.permissions.has("document.verify") && document.scanStatus === "CLEAN" && document.releasedAt && !review?.replacedById;
      return <article className="rounded-2xl border bg-white p-4" key={document.id}><strong>{document.kind}: {document.fileName}</strong>
        <p className="text-sm text-slate-600">{document.mimeType} · {document.sizeBytes} bytes · version {version} · {label(document.scanStatus)} · {review?.replacedById ? "SUPERSEDED" : review?.status ?? "PENDING"}</p>
        {canInspect ? <a className="font-semibold text-teal-700" href={`/api/admin/applications/${application.id}/uploads/${document.id}?inspectionHandoverId=${handover.id}&documentVersion=${version}`} target="_blank" rel="noreferrer">Open exact version for inspection</a> : null}
        {canInspect && inspection && !inspection.confirmedAt ? <HandoverActionForm label="Confirm inspection"><input type="hidden" name="operation" value="INSPECT" /><input type="hidden" name="handoverId" value={handover.id} /><input type="hidden" name="uploadedDocumentId" value={document.id} /><input type="hidden" name="documentVersion" value={version} /><label><input type="checkbox" name="confirmation" required /> I inspected this exact version.</label></HandoverActionForm> : null}
        {!review?.replacedById ? <HandoverActionForm label="Record document decision"><input type="hidden" name="operation" value="DOCUMENT" /><input type="hidden" name="handoverId" value={handover.id} /><input type="hidden" name="uploadedDocumentId" value={document.id} /><input type="hidden" name="documentVersion" value={version} /><select className="input w-full" name="decision" aria-label="Document decision">{canInspect && inspection?.confirmedAt ? <option>VERIFIED</option> : null}<option>REJECTED</option><option>REPLACEMENT_REQUESTED</option></select><input className="input w-full" name="reason" maxLength={1000} placeholder="Document decision reason" /></HandoverActionForm> : null}
      </article>;
    })}</div></section>
    <section><h2 className="text-xl font-bold">Governance history</h2>{audits.map((audit) => <article className="mt-2 rounded-xl border bg-white p-3" key={audit.id}><strong>{audit.action}</strong><p className="text-sm text-slate-600">{audit.createdAt.toLocaleString()} · correlation {audit.correlationId ?? "not recorded"}</p></article>)}</section>
  </main>;
}

function Info({ name, value }: { name: string; value: string }) { return <div><dt className="text-sm text-slate-500">{name}</dt><dd>{value}</dd></div>; }
