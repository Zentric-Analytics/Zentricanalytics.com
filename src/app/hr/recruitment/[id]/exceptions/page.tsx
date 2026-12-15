import Link from 'next/link';
import { RecruitmentForm } from '@/components/RecruitmentForm';
import { ReapplicationForm } from './ReapplicationForm';
import { forbidden, notFound } from 'next/navigation';
import { requireAuthenticatedUser } from '@/lib/hr/permissions/authorize';
import { currentIntakePolicy } from '@/lib/hr/recruitment/candidate-intake-policy';
import { prisma } from '@/lib/prisma';
import { reviewRecruitmentException } from './actions';

export default async function RecruitmentExceptionsPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ result?: string }>;
}) {
  const [{ id }, { result }, auth] = await Promise.all([params, searchParams, requireAuthenticatedUser()]);
  const organizationId = auth.user.organizationId;
  const application = await prisma.jobApplication.findFirst({ where: { id, organizationId, deletedAt: null }, select: {
    id: true, vacancyId: true, version: true, applicationReference: true, candidateIdentityId: true,
    recruitmentStatus: true, currentStageOrder: true,
  } });
  if (!application?.vacancyId) notFound();
  const [vacancy, owner, policy] = await Promise.all([
    prisma.hrVacancy.findFirstOrThrow({ where: { id: application.vacancyId, organizationId },
      select: { id: true, title: true, responsibleHrUserId: true } }),
    prisma.hrFinalHiringOwner.findUnique({ where: { organizationId }, select: { userId: true } }),
    currentIntakePolicy(prisma, organizationId, new Date()),
  ]);
  const actorIsNamedHr = vacancy.responsibleHrUserId === auth.user.id &&
    auth.roles.some(role => role === 'ADMIN' || role === 'HR_ADMIN') && auth.permissions.has('application.review');
  if (owner?.userId !== auth.user.id && !actorIsNamedHr) forbidden();
  const [requests, grants] = await Promise.all([
    prisma.hrRecruitmentException.findMany({ where: { applicationId: id, organizationId }, orderBy: { createdAt: 'desc' } }),
    prisma.hrRecruitmentReapplication.findMany({ where: { previousApplicationId: id, organizationId },
      orderBy: { authorizedAt: 'desc' }, include: { successor: { select: { applicationReference: true } } } }),
  ]);
  const status = application.recruitmentStatus;
  const eligibleGrant = Boolean(application.candidateIdentityId && ['REJECTED', 'WITHDRAWN'].includes(status ?? '') &&
    policy?.reapplicationMode === 'SAME_VACANCY_APPROVED');
  return <main className="space-y-5 p-6">
    <Link href={`/hr/recruitment/${id}`} className="font-semibold underline">Return to application</Link>
    <h1 className="text-2xl font-bold">Application exceptions</h1>
    <p>{application.applicationReference ?? 'Application'} · {vacancy.title}</p>
    {result === 'recorded' && <p role="status">The decision was recorded.</p>}
    {result === 'held' && <p role="alert">The decision could not be recorded. Check current authority, policy, case status and vacancy availability.</p>}
    <section className="space-y-3 rounded-xl border p-4">
      <h2 className="text-xl font-semibold">Reapplication</h2>
      {eligibleGrant ? <ReapplicationForm policyEnd={policy?.effectiveTo?.toISOString()}>
        <input name="operation" value="GRANT_REAPPLICATION" type="hidden" />
        <input name="applicationId" value={id} type="hidden" />
        <input name="intendedVacancyId" value={vacancy.id} type="hidden" />
        <input name="expectedVersion" value={application.version} type="hidden" />
        <label className="block">Reason<textarea name="reason" className="input" minLength={3} maxLength={500} required /></label>
        <label className="block">Expires at (UTC)<input name="expiresAt" className="input" placeholder="2026-12-08T18:00:00Z" required /></label>
        <button className="btn btn-primary" type="submit">Authorize one new application</button>
      </ReapplicationForm> : <p>No applicable reapplication policy or eligible terminal case is available. Retain the previous case and obtain owner-approved policy guidance.</p>}
      {grants.map(grant => <form action={reviewRecruitmentException} className="rounded-lg border p-3" key={grant.id}>
        <p>{grant.successor ? 'Used' : grant.revokedAt ? 'Revoked' : grant.expiresAt <= new Date() ? 'Expired' : 'Unused'} · expires {grant.expiresAt.toISOString()}</p>
        {policy && !grant.successor && !grant.revokedAt && grant.expiresAt > new Date() && <>
          <input name="operation" value="REVOKE_REAPPLICATION" type="hidden" />
          <input name="applicationId" value={id} type="hidden" />
          <input name="grantId" value={grant.id} type="hidden" />
          <button className="btn btn-secondary" type="submit">Revoke grant</button>
        </>}
      </form>)}
    </section>
    <section className="space-y-3 rounded-xl border p-4">
      <h2 className="text-xl font-semibold">Candidate review requests</h2>
      {requests.length === 0 && <p>No candidate requests have been recorded.</p>}
      {requests.map(request => <article className="space-y-2 rounded-lg border p-3" key={request.id}>
        <p>{request.kind === 'APPEAL' ? 'Appeal' : 'Contract withdrawal review'} · {request.status.replaceAll('_', ' ')}</p>
        {request.kind === 'CONTRACT_WITHDRAWAL_REVIEW' && <p>Refer the request for formal contract review. Accepted terms remain binding in the application record.</p>}
        {request.kind === 'APPEAL' && request.status === 'PENDING_REVIEW' &&
          request.requestedCaseVersion === application.version && application.currentStageOrder === 1 &&
          status === 'REJECTED' && policy?.appealMode === 'EARLY_REJECTED_STAGE1_ONLY' ? (
            <RecruitmentForm action={reviewRecruitmentException} className="space-y-2">
              <input name="operation" value="REOPEN_APPEAL" type="hidden" />
              <input name="applicationId" value={id} type="hidden" />
              <input name="exceptionId" value={request.id} type="hidden" />
              <label className="block">Decision reason<textarea name="decisionReason" className="input" minLength={3} maxLength={500} required /></label>
              <button className="btn btn-primary" type="submit">Return this case to Stage 1 review</button>
            </RecruitmentForm>
          ) : request.kind === 'APPEAL' && request.status !== 'APPROVED_REOPEN' ?
            <p>Confirm an applicable approved policy and current case version before deciding.</p> : null}
      </article>)}
    </section>
  </main>;
}
