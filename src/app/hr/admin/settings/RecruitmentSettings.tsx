import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { eligibleCompanyOwnerAccount } from "@/lib/hr/recruitment/company-owner";
import { readOrganizationRecruitmentReadiness } from "@/lib/hr/recruitment/recruitment-readiness";
import { CompanyOwnerSetupForm } from "./CompanyOwnerSetupForm";

export async function RecruitmentSettings({ organizationId, actorId }: { organizationId: string; actorId: string }) {
  const [readiness, eligible] = await Promise.all([
    readOrganizationRecruitmentReadiness(prisma, organizationId),
    prisma.hrUser.findFirst({ where: { ...eligibleCompanyOwnerAccount(organizationId), id: actorId }, select: { id: true } }),
  ]);
  return <>
    <section id="company-owner" className="mt-6 rounded-2xl bg-white p-6">
      <h2 className="text-xl font-bold">Company owner authority</h2>
      {readiness.ownerRevision !== null ? <p className="mt-2">
        {readiness.ownerEligible ? "Established" : "Established. The designated account needs an active account and enrolled MFA."} · Revision {readiness.ownerRevision}
      </p> : <>
        <p className="mt-2">Company owner authority is unconfigured.</p>
        {eligible ? <CompanyOwnerSetupForm /> : <p className="mt-2">An active primary administrator with settings permission and enrolled MFA can establish the initial authority.</p>}
      </>}
    </section>
    <section id="recruitment-readiness" className="mt-6 rounded-2xl bg-white p-6">
      <h2 className="text-xl font-bold">Recruitment readiness</h2>
      <p className="mt-2 text-sm text-slate-600">Organization prerequisites. Open the application’s Recruitment tools for vacancy placement, candidate review, and offer-specific checks.</p>
      <ul className="mt-3 space-y-2 text-sm">
        <li>{readiness.eligiblePrimaryAdmins ? "An MFA-enrolled primary administrator can manage owner authority."
          : "No active primary administrator with enrolled MFA and settings permission was found."} <Link className="underline" href="/hr/security">Security</Link></li>
        <li>{readiness.legalEntities ? `${readiness.legalEntities} effective legal entities` : "No active, effective legal entity"} · <Link className="underline" href="/hr/admin/legal-entities">Manage legal entities</Link></li>
        <li>{readiness.departments ? `${readiness.departments} active departments` : "No active department"} · <Link className="underline" href="/hr/admin/departments">Manage departments</Link></li>
        <li>{readiness.validWorksites ? `${readiness.validWorksites} active worksites with valid time zones` : "No active worksite with a valid time zone and legal entity"}
          {readiness.invalidWorksiteTimezones > 0 && ` · ${readiness.invalidWorksiteTimezones} with an invalid time zone`} · <Link className="underline" href="/hr/admin/locations">Manage locations</Link></li>
        <li>{readiness.openPositions ? `${readiness.openPositions} eligible open or partially filled positions` : "No active, effective open position with active placement"} · <Link className="underline" href="/hr/admin/positions">Manage positions</Link></li>
      </ul>
    </section>
  </>;
}
