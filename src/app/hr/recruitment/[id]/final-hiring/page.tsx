import { notFound } from "next/navigation";
import { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";
import { companyHiringAuthority, finalHiringSnapshot } from "@/lib/hr/recruitment/final-hiring";
import { prisma } from "@/lib/prisma";
import { companyHiringAction } from "./actions";

export const dynamic = "force-dynamic";

export default async function FinalHiringPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ result?: string }>;
}) {
  const auth = await requireAuthenticatedUser();
  const { id: applicationId } = await params;
  const { result } = await searchParams;
  const actor = { organizationId: auth.user.organizationId, applicationId, actorUserId: auth.user.id };
  const authority = await companyHiringAuthority(prisma, actor).catch(() => null);
  if (!authority) notFound();
  const application = await prisma.jobApplication.findFirst({
    where: { id: applicationId, organizationId: actor.organizationId, deletedAt: null },
    select: { applicationReference: true, applicationId: true, roleAppliedFor: true, applicant: { select: { fullName: true } } },
  });
  if (!application) notFound();
  const isOwner = authority.owner.userId === actor.actorUserId;
  const [snapshot, users, grants] = await Promise.all([
    prisma.$transaction((tx) => finalHiringSnapshot(tx, actor), { isolationLevel: "RepeatableRead" }).catch(() => null),
    isOwner ? prisma.hrUser.findMany({
      where: { organizationId: actor.organizationId, id: { not: actor.actorUserId }, status: "ACTIVE", deletedAt: null },
      select: { id: true, email: true }, orderBy: { email: "asc" },
    }) : [],
    isOwner ? prisma.hrFinalHiringDelegate.findMany({
      where: { organizationId: actor.organizationId, applicationId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { appointedAt: "desc" },
    }) : [],
  ]);
  const action = companyHiringAction.bind(null, applicationId);
  return <main className="mx-auto max-w-3xl space-y-6 p-6">
    <header>
      <h1 className="text-2xl font-bold">Company hiring approval</h1>
      <p>{application.applicationReference ?? application.applicationId} · {application.applicant.fullName} · {application.roleAppliedFor}</p>
    </header>
    {result === "recorded" ? <p role="status">Decision or delegation recorded.</p> : result ? <p role="alert">The change could not be recorded. Check your permission and reload the current case.</p> : null}
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Current hiring evidence</h2>
      {snapshot ? <>
        <p>Accepted offer version {snapshot.terms.version} for {snapshot.terms.positionTitle}.</p>
        <p>{snapshot.terms.employmentType} · {snapshot.terms.workMode} · {snapshot.terms.currency} {snapshot.terms.salary.toString()} {snapshot.terms.payFrequency}</p>
        <p>Worksite start {snapshot.terms.startLocalDate} {snapshot.terms.startLocalTime} ({snapshot.terms.startTimezone}).</p>
        <p>{snapshot.evidence.decisionIds.length} current eligibility decisions and {snapshot.evidence.inspectionIds.length} exact document inspections support this review.</p>
        <p>The current agreement, prior approvals and required eligibility checks are included in this decision. A different authorized HR reviewer must complete final approval.</p>
        <form action={action}>
          <input type="hidden" name="intent" value="approve" />
          <input type="hidden" name="expectedDigest" value={snapshot.evidenceDigest} />
          <button className="btn-primary" type="submit">Approve current hiring evidence</button>
        </form>
      </> : <p>Approval is blocked pending a current accepted offer, signed agreement and verified eligibility evidence.</p>}
    </section>
    {isOwner ? <section className="space-y-3">
      <h2 className="text-lg font-semibold">Delegates for this application</h2>
      <form action={action} className="space-y-2">
        <input type="hidden" name="intent" value="appoint" />
        <label className="block">Delegate<select className="input block" name="delegateUserId" required>
          <option value="">Select an active user</option>{users.map((user) => <option key={user.id} value={user.id}>{user.email}</option>)}
        </select></label>
        <label className="block">Expiry with offset<input className="input block" name="expiresAt" placeholder="2027-01-01T18:00:00Z" required /></label>
        <button type="submit">Appoint delegate</button>
      </form>
      {grants.map((grant) => <form action={action} className="flex gap-4" key={grant.id}>
        <input type="hidden" name="intent" value="revoke" /><input type="hidden" name="grantId" value={grant.id} />
        <span>{users.find((user) => user.id === grant.userId)?.email ?? "Inactive delegate"} · {grant.expiresAt.toISOString()}</span>
        <button type="submit">Revoke</button>
      </form>)}
    </section> : null}
  </main>;
}
