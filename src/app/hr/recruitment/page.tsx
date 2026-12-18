import RecruitmentList from "@/app/admin/applications/RecruitmentList";
import { RecruitmentReadiness } from "./RecruitmentReadiness";
import { HR_ADMIN_WORKSPACE_ROLES } from "@/lib/hr/permissions/catalog";
import Link from 'next/link';
import { requireAuthenticatedUser } from '@/lib/hr/permissions/authorize';
import { prisma } from '@/lib/prisma';

export default async function RecruitmentWorkspace({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const auth = await requireAuthenticatedUser();
  const oversight = auth.roles.some(role => HR_ADMIN_WORKSPACE_ROLES.includes(role));
  if (oversight) {
    const canSeeReadiness = (["application.view", "handover.view", "recruitment.admin"] as const).some(permission => auth.permissions.has(permission));
    return <>
      <RecruitmentList searchParams={searchParams} />
      {canSeeReadiness && <div id="pre-hire" className="scroll-mt-4"><RecruitmentReadiness /></div>}
    </>;
  }
  const now = new Date();
  const vacancies = await prisma.hrVacancy.findMany({ where: {
    organizationId: auth.user.organizationId,
    OR: [
      { createdById: auth.user.id }, { responsibleHrUserId: auth.user.id },
      { hiringTeam: { status: 'ACTIVE' as const, members: { some: {
        userId: auth.user.id, status: 'ACTIVE' as const, effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
      } } } },
    ],
  }, select: { id: true } });
  const applications = await prisma.jobApplication.findMany({ where: {
    organizationId: auth.user.organizationId, deletedAt: null,
    vacancyId: { in: vacancies.map(v => v.id) },
  }, include: { applicant: true }, orderBy: { createdAt: 'desc' } });
  return <section className="space-y-4"><h1 className="text-2xl font-bold">Recruitment &amp; Pre-hire</h1>
    <p>Review the preserved application stages. Actions are restricted to the assigned team, creator or delegate, and named HR person. Applications without a vacancy link cannot be changed.</p>
    {!applications.length && <p className="rounded-2xl border bg-white p-4">No applications are assigned to your recruitment scope.</p>}
    {applications.map((app) => <article key={app.id} className="rounded border p-4"><Link href={`/hr/recruitment/${app.id}`}>{app.applicant.fullName} — {app.applicationId}</Link><p>Stage {app.currentStageOrder}: {app.recruitmentStatus === 'WITHDRAWN' ? 'Withdrawn' : app.status}</p></article>)}
  </section>;
}
