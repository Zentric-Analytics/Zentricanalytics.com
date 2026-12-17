import Link from "next/link";
import { BriefcaseBusiness, CalendarDays, ClipboardCheck, UserRoundPlus } from "lucide-react";
import { requireAnyPermission } from "@/lib/hr/permissions/authorize";
import { prisma } from "@/lib/prisma";

const label = (value: string | null) => (value ?? "UNCLASSIFIED").replaceAll("_", " ");

export async function RecruitmentReadiness() {
  const auth = await requireAnyPermission(["application.view", "handover.view", "recruitment.admin"]);
  const organizationId = auth.user.organizationId;
  const [applications, interviews, handovers, preHires] = await Promise.all([
    prisma.jobApplication.findMany({
      where: { organizationId, recruitmentStatus: { not: null } },
      include: { applicant: true },
      orderBy: { updatedAt: "desc" },
      take: 100,
    }),
    prisma.hrInterview.findMany({
      where: { organizationId },
      orderBy: { startsAt: "asc" },
      take: 50,
    }),
    prisma.hrRecruitmentHandover.findMany({
      where: { organizationId },
      include: { requirements: true, documentReviews: true },
      orderBy: { updatedAt: "desc" },
      take: 100,
    }),
    prisma.hrEmployee.findMany({
      where: { organizationId, employmentStatus: { in: ["PRE_HIRE", "READY_FOR_START", "ON_HOLD"] } },
      orderBy: { startDate: "asc" },
    }),
  ]);
  return <section className="mt-7" aria-label="Recruitment and pre-hire readiness">
    <div className="hr-grid-4">{[
      {label:"Applications",value:applications.length,icon:BriefcaseBusiness},
      {label:"Upcoming interviews",value:interviews.filter((item) => item.status === "SCHEDULED").length,icon:CalendarDays},
      {label:"HR handovers",value:handovers.length,icon:ClipboardCheck},
      {label:"Pre-hires",value:preHires.length,icon:UserRoundPlus},
    ].map(({label,value,icon:Icon}) => <article className="hr-card hr-stat" key={label}><span className="hr-icon"><Icon /></span><span><strong>{value}</strong><p>{label}</p></span></article>)}</div>

    <section className="mt-7 grid gap-5 xl:grid-cols-2">
      <div><h2 className="text-xl font-bold">HR handovers</h2><div className="mt-3 space-y-3">
        {handovers.map((handover) => {
          const blocking = handover.requirements.filter((item) => item.blocking && !["VERIFIED","WAIVED"].includes(item.status)).length;
          const documents = handover.documentReviews.filter((item) => item.reviewScope === "HR" && item.status !== "VERIFIED").length;
          return <article className="rounded-2xl border bg-white p-4" key={handover.id}><div className="flex justify-between gap-3"><strong>{label(handover.status)}</strong><span>v{handover.version}</span></div><p className="mt-2 text-sm text-slate-600">{blocking} blocking requirements · {documents} document actions</p><Link className="mt-3 inline-block font-bold text-teal-700" href={`/hr/admin/handovers/${handover.id}`}>Review HR handover</Link></article>;
        })}
        {!handovers.length ? <p className="rounded-2xl border bg-white p-5 text-slate-600">No accepted offers await HR handover.</p> : null}
      </div></div>
      <div><h2 className="text-xl font-bold">Pre-hire readiness</h2><div className="mt-3 space-y-3">
        {preHires.map((employee) => {
          return <article className="rounded-2xl border bg-white p-4" key={employee.id}><div className="flex justify-between gap-3"><strong>{employee.legalFirstName} {employee.lastName}</strong><span>{label(employee.employmentStatus)}</span></div><p className="mt-2 text-sm text-slate-600">{employee.employeeNumber} · starts {employee.startDate?.toLocaleDateString() ?? "not set"}</p>{employee.recruitmentApplicationId && <Link className="mt-3 inline-block font-bold text-teal-700" href={`/hr/recruitment/${employee.recruitmentApplicationId}/access`}>Manage employee access</Link>}</article>;
        })}
        {!preHires.length ? <p className="rounded-2xl border bg-white p-5 text-slate-600">No pre-hires are awaiting start readiness.</p> : null}
      </div></div>
    </section>
  </section>;
}
