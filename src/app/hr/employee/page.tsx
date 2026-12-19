import Link from "next/link";
import { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";
import { prisma } from "@/lib/prisma";
import { formatEmploymentStart } from "@/lib/hr/recruitment/employment-start";

export default async function EmployeeDashboard() {
  const auth = await requireAuthenticatedUser({ allowEmployeePreparation: true });
  const { user } = auth;
  const name = user.employee?.preferredName ?? user.employee?.legalFirstName ?? user.email;
  if (auth.accessMode === "preparation") {
    const offer = user.employee?.recruitmentApplicationId ? await prisma.hrRecruitmentOffer.findFirst({ where: {
      organizationId: user.organizationId, applicationId: user.employee.recruitmentApplicationId, status: "ACCEPTED",
    }, include: { acceptedVersion: true } }) : null;
    return <><h1 className="text-3xl font-bold">Employee account preparation</h1><p className="mt-2 text-slate-600">Welcome, {name}. Your HRMS account is secured and your employment is not yet active.</p>
      <dl className="mt-5 space-y-2 rounded-xl border p-4"><div><dt className="font-semibold">Employment status</dt><dd>{user.employee?.employmentStatus ?? "Review required"}</dd></div>
        <div><dt className="font-semibold">Accepted contractual start</dt><dd>{offer?.acceptedVersion ? formatEmploymentStart(offer.acceptedVersion) : "Not available; authorized HR review is required."}</dd></div></dl>
      <p className="mt-4">Operational employee self-service remains unavailable until all approved employment readiness requirements are met and activation is recorded. The system will recheck automatically.</p>
      <Link className="btn btn-secondary mt-4 inline-flex" href="/hr/security">Account security</Link></>;
  }
  return <>
    <h1 className="text-3xl font-bold">My HR dashboard</h1>
    <p className="mt-2 text-slate-600">Welcome, {name}.</p>
    <div className="mt-5 flex flex-wrap gap-3">
      <Link className="btn btn-primary inline-flex" href="/hr/employee/profile">My profile</Link>
      <Link className="btn btn-secondary inline-flex" href="/hr/security">Account security</Link>
    </div>
  </>;
}
