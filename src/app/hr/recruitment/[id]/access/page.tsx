import { prisma } from "@/lib/prisma";
import { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";
import { recordMailboxProofAction, sendLinkedInvitationAction, reconcileEmploymentAction } from "./actions";
import { mailboxVerificationConfigured, verifiedEmployeeMailbox } from "@/lib/hr/recruitment/mailbox-proof";
import { findEmployeeAccountGrant } from "@/lib/hr/auth/employee-account-grants";
import { ReviewedFlowForm } from "./ReviewedFlowForm";

export default async function EmployeeAccessPage({ params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuthenticatedUser();
  if (auth.user.status !== "ACTIVE" || (!auth.roles.includes("HR_ADMIN") && !auth.roles.includes("ADMIN"))) {
    throw new Error("Active HR or administrator access is required to view new-hire access history.");
  }
  const isPrimaryAdministrator = auth.user.isPrimaryAdmin && auth.roles.includes("ADMIN");
  const { id } = await params;
  const app = await prisma.jobApplication.findFirstOrThrow({ where: { id, organizationId: auth.user.organizationId, deletedAt: null }, include: { applicant: true, hrEmployee: true, emails: { where: { template: "hr-mailbox-welcome" }, select: { id: true, createdAt: true, status: true }, orderBy: { createdAt: "desc" }, take: 10 } } });
  const vacancy = app.vacancyId ? await prisma.hrVacancy.findFirstOrThrow({ where: { id: app.vacancyId, organizationId: auth.user.organizationId }, include: { responsibleHrUser: true } }) : null;
  if (!vacancy || (vacancy.responsibleHrUserId !== auth.user.id && !isPrimaryAdministrator)) throw new Error("Only the assigned HR person or primary administrator may manage new-hire access.");
  const employee = app.hrEmployee;
  const scope = employee ? { organizationId: auth.user.organizationId, actorUserId: auth.user.id,
    targetEmployeeId: employee.id, targetUserId: employee.userId ?? undefined } : null;
  const [mailboxReady, mayRecord, mayInvite, mailboxConfigured] = scope && employee ? await Promise.all([
    verifiedEmployeeMailbox(prisma, employee),
    findEmployeeAccountGrant(prisma, scope, "MAILBOX_VERIFY"),
    findEmployeeAccountGrant(prisma, scope, "INVITATION_ISSUE"),
    mailboxVerificationConfigured(prisma, employee),
  ]) : [false, null, null, false];
  const invitations = app.hrEmployee?.userId ? await prisma.hrAccountInvitation.findMany({
    where: { organizationId: auth.user.organizationId, userId: app.hrEmployee.userId },
    select: { id: true, createdAt: true, expiresAt: true, usedAt: true, archivedAt: true, status: true, createdBy: { select: { email: true } } },
    orderBy: { createdAt: "desc" }, take: 10,
  }) : [];
  return <main className="mx-auto max-w-3xl space-y-5 p-6">
    <h1 className="text-2xl font-bold">Company mailbox and HRMS invitation</h1>
    <p>{app.applicant.fullName} · {app.applicationId}</p>
    <p>Personal delivery address: {app.applicant.email}</p>
    {app.hrEmployee && <section className="rounded-xl border p-4">
      <h2 className="text-xl font-bold">Employment handover</h2>
      <p>Employment status: {app.hrEmployee.employmentStatus}. Account setup does not activate employment.</p>
      <p>For a previously completed application with missing employment details, reconcile the accepted offer into the same employee record. Conflicting assignments are blocked for HR review; activation and onboarding checks are not bypassed.</p>
      <form action={reconcileEmploymentAction}><input type="hidden" name="applicationId" value={id} /><button className="btn btn-primary">Reconcile accepted employment details</button></form>
      <ReviewedFlowForm applicationId={id} />
    </section>}
    <h2 className="text-xl font-bold">Company mailbox verification</h2>
    <p>Use the approved provider-managed or protected setup channel. Mailbox credentials stay in that channel.</p>
    <p>Assigned address: {employee?.companyEmail ?? "Pending assignment"} · {mailboxReady ? "Verified" : "Awaiting current mailbox proof"}</p>
    {mayRecord && employee?.companyEmail && mailboxConfigured ? <form action={recordMailboxProofAction} className="grid gap-3">
      <input type="hidden" name="applicationId" value={id} />
      <label>Signed mailbox-control receipt<textarea className="input" name="signedReceipt" autoComplete="off" maxLength={3200} required /></label>
      <button className="btn btn-primary">Verify company mailbox</button>
    </form> : <p>Mailbox verification requires an approved provider, an assigned address and a current account-security grant.</p>}
    <h2 className="text-xl font-bold">Historical message receipts</h2>
    {app.emails.map(email => <p key={email.id}>{email.createdAt.toLocaleString()} · {email.status}</p>)}
    {!app.emails.length && <p>No mailbox messages recorded.</p>}
    <h2 className="text-xl font-bold">HRMS invitation history</h2>
    <p>Latest 10 invitations. Creation is not proof of delivery or mailbox security setup.</p>
    {invitations.map(invitation => <p key={invitation.id}>{invitation.createdAt.toLocaleString()} · {invitation.archivedAt ? "Archived" : invitation.status} · Issued by {invitation.createdBy.email} · {invitation.usedAt ? `Accepted ${invitation.usedAt.toLocaleString()}` : `Expires ${invitation.expiresAt.toLocaleString()}`}</p>)}
    {!invitations.length && <p>No HRMS invitations recorded.</p>}
    <p>Invitation issuance requires current mailbox-control proof and an authorized operator.</p>
    {employee && mailboxReady && mayInvite && <form action={sendLinkedInvitationAction}><input type="hidden" name="employeeId" value={employee.id} /><button className="btn btn-primary">Issue HRMS invitation</button></form>}
    <a href={`/hr/recruitment/${id}`}>Back to application history</a>
    {app.hrEmployee && auth.permissions.has("employee.read_all") && <a href={`/hr/admin/employees/${app.hrEmployee.id}`}>Open linked employee history</a>}
  </main>;
}
