import { prisma } from "@/lib/prisma";
import { formatEmploymentStart } from "@/lib/hr/recruitment/employment-start";
import { PortalForm } from "./PortalForm";
import { PortalSubmitButton } from "./PortalSubmitButton";
import { submitOfferAmendmentDecision } from "./offer-amendment-actions";
import offerStyles from "./portal-offer.module.css";

export async function OfferAmendmentCard({ organizationId, applicationId, offerId, acceptedVersionId }: {
  organizationId: string; applicationId: string; offerId: string; acceptedVersionId: string;
}) {
  const amendment = await prisma.hrRecruitmentOfferAmendment.findFirst({ where: {
    organizationId, applicationId, offerId, baseOfferVersionId: acceptedVersionId, status: "ISSUED",
  }, select: { id: true, candidateSummary: true, proposedOfferVersionId: true, version: true, policyId: true, category: true },
  orderBy: { createdAt: "desc" } });
  if (!amendment) return null;
  const now = new Date();
  const [proposed, owner, withdrawal] = await Promise.all([
    prisma.hrRecruitmentOfferVersion.findFirst({ where: { id: amendment.proposedOfferVersionId, offerId } }),
    prisma.hrFinalHiringOwner.findUnique({ where: { organizationId }, select: { userId: true, revision: true } }),
    prisma.hrRecruitmentException.findFirst({ where: { organizationId, applicationId, kind: "CONTRACT_WITHDRAWAL_REVIEW",
      status: "HELD_FOR_CONTRACT_REVIEW" }, select: { id: true } }),
  ]);
  if (!proposed) return null;
  const policy = owner && await prisma.hrRecruitmentOfferAmendmentPolicy.findFirst({ where: {
    id: amendment.policyId, organizationId, ownerUserId: owner.userId, ownerRevision: owner.revision, category: amendment.category,
    effectiveFrom: { lte: now }, expiresAt: { gt: now }, revokedAt: null,
  }, select: { id: true } });
  const canRespond = proposed.expiresAt > now && !withdrawal;
  const text = typeof proposed.terms === "object" && proposed.terms && !Array.isArray(proposed.terms) && typeof proposed.terms.text === "string"
    ? proposed.terms.text : null;
  return <section className={`card mb-5 space-y-4 p-5 ${offerStyles.amendment}`} aria-labelledby="offer-amendment-title">
    <h2 className={`text-xl font-bold ${offerStyles.heading}`} id="offer-amendment-title">Proposed employment offer amendment v{proposed.version}</h2>
    <p className="whitespace-pre-wrap">{amendment.candidateSummary}</p>
    <dl className={`grid gap-2 text-sm sm:grid-cols-2 ${offerStyles.facts}`}>
      <div><dt>Proposed employment start</dt><dd>{formatEmploymentStart(proposed)}</dd></div>
      <div><dt>Proposed base compensation</dt><dd>{proposed.currency} {proposed.salary.toString()} {proposed.payFrequency}</dd></div>
      <div><dt>Proposed work arrangement</dt><dd>{proposed.workMode}</dd></div>
      <div><dt>Response deadline</dt><dd>{proposed.expiresAt.toISOString()}</dd></div>
    </dl>
    {text ? <p className={`whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-sm ${offerStyles.terms}`}>{text}</p> : null}
    <p>Your currently accepted terms remain in effect unless you accept this amendment. Acceptance restarts the signed agreement and its dependent reviews.</p>
    {canRespond ? <PortalForm stage="stage4" action={submitOfferAmendmentDecision} className={`space-y-3 ${offerStyles.decision}`}>
      <input type="hidden" name="amendmentId" value={amendment.id} /><input type="hidden" name="proposedOfferVersionId" value={proposed.id} />
      <input type="hidden" name="expectedVersion" value={amendment.version} />
      <label className="grid gap-1">Optional decision note<textarea className="input" name="candidateDecisionNote" maxLength={1000} /></label>
      <label className={`flex gap-2 ${offerStyles.confirmation}`}><input name="confirmation" type="checkbox" required /><span>This decision applies to proposal v{proposed.version}.<span aria-hidden="true" className={offerStyles.requiredMark}>*</span></span></label>
      <div className={`flex gap-2 ${offerStyles.actions}`}>
        {policy ? <PortalSubmitButton className="btn btn-primary" name="decision" value="ACCEPT">Accept amended terms</PortalSubmitButton> : null}
        <PortalSubmitButton className="btn btn-secondary" name="decision" value="DECLINE">Decline amendment</PortalSubmitButton>
      </div>
      {!policy ? <p>This proposal requires renewed company authorization before you can accept it.</p> : null}
    </PortalForm> : <p>{withdrawal ? "Amendments are on hold while HR reviews your contract withdrawal request." : "This proposal has expired."}</p>}
  </section>;
}
