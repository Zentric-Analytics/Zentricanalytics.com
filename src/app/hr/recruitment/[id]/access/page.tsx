import { prisma } from "@/lib/prisma";
import { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";
import { activateLinkedEmployeeAction, confirmCompanyMailboxAccessAction, sendLinkedInvitationAction, reconcileEmploymentAction, requestPersonalEmailVerificationAction } from "./actions";
import { ReviewedFlowForm } from "./ReviewedFlowForm";
import { MailboxSetupForm } from "./MailboxSetupForm";
import { contractualStartReached, formatEmploymentStart } from "@/lib/hr/recruitment/employment-start";
import { normalizeHrEmail } from "@/lib/hr/auth/crypto";
import { employeePersonalEmailDigest, isExistingPersonalEmailProof } from "@/lib/hr/recruitment/employee-personal-email-verification";

function messageStatus(status: string, holdReason?: string | null) {
  switch (status) {
    case "PENDING": return "Queued";
    case "PROCESSING": return "Sending";
    case "PROVIDER_ACCEPTED": return "Accepted by provider · recipient delivery not yet confirmed";
    case "DELIVERY_UNCONFIRMED": return "Provider accepted · delivery evidence not received";
    case "DELAYED": return "Recipient server reports a delay";
    case "DELIVERED": return "Delivered to recipient server · inbox placement and reading are not confirmed";
    case "BOUNCED": return "Bounced by recipient server";
    case "PROVIDER_FAILED": return "Email provider reports failure";
    case "FAILED": return "Failed · retry scheduled";
    case "ABANDONED": return "Failed · retries stopped";
    case "HELD": return holdReason === "STAGING_RECIPIENT_NOT_ALLOWLISTED" ? "Held by staging recipient policy" : "Held for review";
    default: return status;
  }
}

function requirement(label: string, complete: boolean, detail?: string) {
  return <li className="flex items-start gap-2" key={label}><span aria-hidden="true">{complete ? "✓" : "•"}</span><span><strong>{label}:</strong> {complete ? "Complete" : "Pending"}{detail ? ` · ${detail}` : ""}</span></li>;
}

function activationReason(reason?: string | null) {
  switch (reason) {
    case "GOVERNED_START_RECONCILIATION_REQUIRED": return "Reconcile the employee record with the accepted offer above. The scheduled worker will reevaluate after reconciliation succeeds.";
    case "FINAL_HIRING_RECONCILIATION_REQUIRED": return "Authorized HR must reconcile final hiring evidence before activation can proceed.";
    case "START_DATE_NOT_REACHED": return "The accepted contractual start time has not been reached; automatic activation will retry afterward.";
    case "CURRENT_EMAIL_VERIFICATION_REQUIRED": return "Complete email verification for the assigned company account.";
    case "COMPANY_MAILBOX_ACCESS_UNVERIFIED": return "Assigned HR must confirm access to the company mailbox before activation.";
    case "COMPANY_EMAIL_NOT_ACTIVE": return "Complete and verify company mailbox setup before activation.";
    case "security_setup_incomplete": return "The employee must complete password and multi-factor authentication setup.";
    case "LINKED_COMPANY_ACCOUNT_REQUIRED": return "Authorized HR must link the employee to the existing company account.";
    case "EMPLOYEE_ROLE_REQUIRED": return "The linked account needs the approved employee role.";
    default: return reason ? "Activation needs authorized HR review. Review the readiness items above." : "The scheduled worker will reevaluate readiness.";
  }
}

function activationAttemptSummary(status: string, reason?: string | null) {
  if (status === "ACTIVATED") return "Activation completed successfully.";
  if (reason === "START_DATE_NOT_REACHED") return "Readiness is recorded; activation is waiting for the accepted contractual start time.";
  if (status === "RETRY") return "A temporary service issue occurred; automatic retry is scheduled.";
  if (status === "REVIEW_REQUIRED") return "Authorized HR review is required before activation can proceed.";
  return activationReason(reason);
}

function activationOutcome(result?: string) {
  if (!result) return null;
  if (["ACTIVATED", "ALREADY_ACTIVE"].includes(result)) return "Employee activation is complete.";
  if (result === "BUSY") return "An activation check is already running. The scheduled worker will retry.";
  if (result === "RETRY") return "A temporary activation problem occurred. The scheduled worker will retry automatically.";
  if (result === "REVIEW_REQUIRED" || result === "BLOCKED") return "Activation is waiting on an outstanding requirement. Review the readiness items and latest attempt below.";
  return activationReason(result);
}

export default async function EmployeeAccessPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ activation?: string; employment?: string; reason?: string; emailVerification?: string; expires?: string; mailboxSetup?: string; invitation?: string }> }) {
  const auth = await requireAuthenticatedUser();
  if (auth.user.status !== "ACTIVE" || (!auth.roles.includes("HR_ADMIN") && !auth.roles.includes("ADMIN"))) throw new Error("Active HR or administrator access is required to view employee setup history.");
  const isPrimaryAdministrator = auth.user.isPrimaryAdmin && auth.roles.includes("ADMIN");
  const { id } = await params;
  const { activation: activationResult, employment: employmentResult, reason: employmentReason, emailVerification: emailVerificationResult, expires, mailboxSetup, invitation: invitationResult } = await searchParams;
  const app = await prisma.jobApplication.findFirstOrThrow({ where: { id, organizationId: auth.user.organizationId, deletedAt: null }, include: {
    applicant: { include: { candidateIdentity: { include: { policy: true } } } }, candidateIdentity: true, stages: { where: { stageOrder: 8 }, select: { status: true } },
    hrEmployee: { include: { department: true, jobPosition: true, mailboxVerifiedBy: { select: { email: true } }, user: { select: { id: true, email: true, status: true, emailVerifiedAt: true, passwordHash: true, mfaEnabled: true, mfaSecretEncrypted: true, lastLoginAt: true } } } },
  } });
  const vacancy = app.vacancyId ? await prisma.hrVacancy.findFirstOrThrow({ where: { id: app.vacancyId, organizationId: auth.user.organizationId }, include: { responsibleHrUser: true } }) : null;
  if (!vacancy || (vacancy.responsibleHrUserId !== auth.user.id && !isPrimaryAdministrator)) throw new Error("Only the assigned HR person or primary administrator may manage this employee setup workspace.");
  const employee = app.hrEmployee;
  const finalApproved = app.status === "Hired" && app.stages.some(stage => stage.status === "Approved");
  const existingEmailProof = isExistingPersonalEmailProof(app.applicant.candidateIdentity, app.applicant, auth.user.organizationId);
  const recoveryEmailProof = employee ? await prisma.hrEmployeePersonalEmailVerification.findFirst({ where: {
    organizationId: auth.user.organizationId, applicationId: id, status: "VERIFIED", recipientEmailDigest: employeePersonalEmailDigest(app.applicant.email),
  }, orderBy: { verifiedAt: "desc" }, select: { verifiedAt: true } }) : null;
  const personalEmailVerified = existingEmailProof || Boolean(recoveryEmailProof);
  const companyEmail = normalizeHrEmail(employee?.companyEmail ?? "");
  const mailboxVerified = Boolean(employee?.mailboxVerifiedAt && employee.mailboxVerifiedEmail === companyEmail);
  const emailVerified = Boolean(employee?.user?.emailVerifiedAt && normalizeHrEmail(employee.user.email) === companyEmail);
  const offer = employee ? await prisma.hrRecruitmentOffer.findFirst({ where: { organizationId: auth.user.organizationId, applicationId: id, status: "ACCEPTED" }, include: { acceptedVersion: true } }) : null;
  const term = offer?.acceptedVersion;
  const now = new Date();
  const startReached = Boolean(term && contractualStartReached(term, now));
  const invitations = employee?.userId ? await prisma.hrAccountInvitation.findMany({ where: { organizationId: auth.user.organizationId, userId: employee.userId },
    select: { id: true, createdAt: true, expiresAt: true, usedAt: true, archivedAt: true, status: true, createdBy: { select: { email: true } } },
    orderBy: { createdAt: "desc" }, take: 10,
  }) : [];
  const communications = employee ? await prisma.hrEmailOutbox.findMany({ where: { organizationId: auth.user.organizationId,
    OR: [
      { template: "hr-mailbox-welcome", payload: { path: ["employeeId"], equals: employee.id } },
      ...(employee.user?.email ? [{ template: { in: ["hr-account-invitation", "hr-mfa-enrollment", "hr-employee-activated"] }, recipient: employee.user.email }] : []),
    ] }, select: { id: true, template: true, recipient: true, createdAt: true, providerAcceptedAt: true, deliveredAt: true, status: true, holdReason: true },
    orderBy: { createdAt: "desc" }, take: 25,
  }) : [];
  const activationRecord = employee ? await prisma.hrRecruitmentActivation.findUnique({ where: { employeeId: employee.id } }) : null;
  const activationAttempts = employee ? await prisma.hrRecruitmentActivationAttempt.findMany({ where: { organizationId: auth.user.organizationId, employeeId: employee.id },
    select: { startedAt: true, finishedAt: true, source: true, status: true, reasonCode: true, actor: { select: { email: true } } },
    orderBy: { attemptNumber: "desc" }, take: 5,
  }) : [];
  const setupEmail = communications.find(item => item.template === "hr-mailbox-welcome" && item.status !== "FAILED" && item.status !== "BOUNCED" && item.status !== "ABANDONED" && item.status !== "HELD");
  const invitationAccepted = invitations.some(item => item.usedAt && !item.archivedAt);
  const assignedHr = vacancy.responsibleHrUserId === auth.user.id;
  const canManageLifecycle = isPrimaryAdministrator || assignedHr;
  const canInvite = canManageLifecycle && auth.permissions.has("user.invite");
  const canVerifyMailbox = canManageLifecycle && auth.permissions.has("employee.update");
  const canManuallyActivate = canManageLifecycle && auth.permissions.has("employee.activate");
  const accountEligible = Boolean(!employee?.user || (employee.user.status === "INVITED" && !employee.user.passwordHash && !employee.user.mfaEnabled));
  const canIssueInvitation = Boolean(canInvite && employee?.companyEmail && mailboxVerified && accountEligible);
  const hasOutstandingInvitation = invitations.some(item => !item.usedAt && !item.archivedAt && item.status === "ACTIVE");

  return <section className="mx-auto max-w-4xl space-y-6">
    <header><h1 className="text-3xl font-bold">Employee Account Setup</h1><p className="mt-2">{app.applicant.fullName} · {app.applicationId}</p><p>Personal delivery address: {app.applicant.email} · {personalEmailVerified ? `Ownership verified${recoveryEmailProof?.verifiedAt ? ` on ${recoveryEmailProof.verifiedAt.toLocaleString()}` : " through existing Stage 1 evidence"}` : "Ownership verification required"}</p></header>
    {employee ? <>
      <section className="space-y-3 rounded-xl border p-5">
        <h2 className="text-xl font-bold">Employment information</h2>
        <dl className="grid gap-2 sm:grid-cols-2"><div><dt className="font-semibold">Employee number</dt><dd>{employee.employeeNumber}</dd></div><div><dt className="font-semibold">Status</dt><dd>{employee.employmentStatus}</dd></div>
          <div><dt className="font-semibold">Department</dt><dd>{employee.department?.name ?? "Not assigned"}</dd></div><div><dt className="font-semibold">Job position</dt><dd>{employee.jobPosition?.name ?? "Not assigned"}</dd></div>
          <div><dt className="font-semibold">Employee record work mode</dt><dd>{employee.workMode ?? "Not set"}</dd></div><div><dt className="font-semibold">Accepted offer work mode</dt><dd>{term?.workMode ?? "Accepted offer terms not available"}</dd></div>
          <div><dt className="font-semibold">Employee record start date</dt><dd>{employee.startDate?.toLocaleDateString() ?? "Not synchronized"}</dd></div><div><dt className="font-semibold">Accepted contractual start</dt><dd>{term ? formatEmploymentStart(term) : "Accepted offer terms not available"}</dd></div></dl>
        <p>Employment data is reconciled from the exact accepted offer version. Generic profile editing cannot change these authoritative fields.</p>
        {employmentResult === "reconciled" && <p role="status" className="rounded bg-green-50 p-3">Employment details were reconciled from the accepted offer and recorded in the employee record.</p>}
        {employmentResult === "current" && <p role="status" className="rounded bg-green-50 p-3">Employment details already match the accepted offer. No employee fields needed updating.</p>}
        {employmentResult === "blocked" && <p role="alert" className="rounded bg-amber-50 p-3">Reconciliation is blocked: {employmentReason ?? "Review the approved offer and employee record, then resolve any conflicting authoritative terms."} Conflicts require governed HR review; this action does not overwrite them.</p>}
        <form action={reconcileEmploymentAction}><input type="hidden" name="applicationId" value={id} /><button className="btn btn-secondary">Reconcile accepted employment details</button></form>
        <ReviewedFlowForm applicationId={id} />
      </section>

      <section className="space-y-4 rounded-xl border p-5">
        <h2 className="text-xl font-bold">1. Company mailbox setup</h2>
        <p>HRMS manages onboarding for an existing mailbox. It does not create mailboxes or manage email hosting.</p>
        <p><strong>Assigned company email:</strong> {employee.companyEmail ?? "Not assigned"} · {mailboxVerified ? `Verified ${employee.mailboxVerifiedAt?.toLocaleString()} by ${employee.mailboxVerifiedBy?.email ?? "HR reviewer"}` : "Mailbox access not verified"}</p>
        {mailboxSetup === "queued" && <p role="status" className="rounded bg-green-50 p-3">Setup instructions were queued for the verified personal email. Check the communication status below; queuing does not confirm inbox delivery.</p>}
        {mailboxSetup && mailboxSetup !== "queued" && <p role="alert" className="rounded bg-amber-50 p-3">{({ invalid: "Check the setup method and required fields.", link: "The provider link must be HTTPS and use the assigned mailbox login host.", instruction: "Remove credentials or codes from the instructions field.", verified: "Verify the candidate's personal email before sending setup instructions.", duplicate: "This company email is already assigned to another employee.", authority: "Your account does not have the required employee invitation permission.", failed: "Mailbox setup could not be queued. Review the employee record and try again." } as Record<string, string>)[mailboxSetup] ?? "Mailbox setup could not be completed."}</p>}
        {canInvite && personalEmailVerified && <MailboxSetupForm employeeId={employee.id} applicationId={id} companyEmail={employee.companyEmail ?? ""} loginUrl={employee.mailboxLoginUrl ?? ""} instructions={employee.mailboxInstructions ?? ""} />}
        {!personalEmailVerified && <div className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-4"><p role="status">Mailbox setup is blocked until the owner of the existing personal email address confirms access. Document review does not prove mailbox ownership. Authorized HR can send a single-use code to that address; the candidate enters it without restarting recruitment.</p>
          {canManageLifecycle && canInvite && <form action={requestPersonalEmailVerificationAction}><input type="hidden" name="applicationId" value={id} /><button className="btn btn-secondary">Send personal email verification code</button></form>}
          {emailVerificationResult === "sent" && <p role="status">Verification email was accepted by the configured provider. Inbox delivery is not confirmed. {expires ? `The code expires at ${new Date(expires).toLocaleString()}.` : ""}</p>}
          {emailVerificationResult === "limited" && <p role="alert">The request limit was reached. Wait before requesting another code.</p>}
          {emailVerificationResult === "blocked" && <p role="alert">Verification could not be sent: {employmentReason ?? "Resolve the displayed permission, contact or approved recipient-policy requirement, then retry."}</p>}
        </div>}
        {setupEmail && !mailboxVerified && canVerifyMailbox && <form action={confirmCompanyMailboxAccessAction} className="space-y-2 rounded-lg border p-4">
          <input type="hidden" name="applicationId" value={id} /><input type="hidden" name="employeeId" value={employee.id} />
          <p>Setup notice status: {messageStatus(setupEmail.status, setupEmail.holdReason)} · Created {setupEmail.createdAt.toLocaleString()}</p>
          <label className="flex items-start gap-2"><input type="checkbox" name="confirmed" value="yes" required /><span>I confirm the employee has demonstrated access to this exact assigned company mailbox.</span></label>
          <p>This is HR's recorded confirmation, not independent technical proof of mailbox-provider MFA.</p>
          <button className="btn btn-secondary">Confirm mailbox access</button>
        </form>}
      </section>

      <section className="space-y-3 rounded-xl border p-5">
        <h2 className="text-xl font-bold">2. HRMS account and MFA setup</h2>
        {invitationResult === "sent" && <p role="status" className="rounded bg-green-50 p-3">The eligible invitation was queued. Check communication history for provider and recipient delivery evidence.</p>}
        {invitationResult && invitationResult !== "sent" && <p role="alert" className="rounded bg-amber-50 p-3">{({ already_setup: "This account already has setup credentials or is no longer eligible for an invitation. The employee should sign in or use Forgot Password; no account was changed.", identity_review: "The company email is linked to a different account. Authorized identity review is required; records were not relinked.", authority: "Your account is not authorized to issue this invitation.", failed: "The invitation could not be queued. Reload the current account state and contact HR if the issue persists.", invalid: "The invitation request was invalid." } as Record<string, string>)[invitationResult] ?? "Invitation processing needs review."}</p>}
        <ul className="space-y-2">
          {requirement("HRMS invitation accepted", invitationAccepted)}
          {requirement("Company email verified", emailVerified)}
          {requirement("Password established", Boolean(employee.user?.passwordHash))}
          {requirement("HRMS MFA enabled", Boolean(employee.user?.mfaEnabled && employee.user.mfaSecretEncrypted))}
        </ul>
        <p>Invitation, password and MFA setup prepare an account; they do not activate employment. The scheduler reevaluates eligible records every five minutes and retries blocked readiness on a bounded backoff.</p>
        {canIssueInvitation && !hasOutstandingInvitation && <form action={sendLinkedInvitationAction}><input type="hidden" name="applicationId" value={id} /><input type="hidden" name="employeeId" value={employee.id} /><button className="btn btn-primary">Issue HRMS invitation to verified company email</button></form>}
        {employee.user?.passwordHash && <p className="rounded bg-slate-50 p-3">A password is already established. The employee should sign in or use Forgot Password. MFA enrollment resumes after authentication.</p>}
        {employee.user && employee.user.status !== "INVITED" && !employee.user.passwordHash && <p role="status" className="rounded bg-amber-50 p-3">This account is restricted or inconsistent. Authorized review is required before another invitation can be issued.</p>}
        {canManuallyActivate && ["PRE_HIRE", "READY_FOR_START"].includes(employee.employmentStatus) && <form action={activateLinkedEmployeeAction}><input type="hidden" name="applicationId" value={id} /><button className="btn btn-secondary">Activate employee manually (authorized recovery)</button></form>}
      </section>

      <section className="space-y-3 rounded-xl border p-5">
        <h2 className="text-xl font-bold">3. Employee activation</h2>
        <ul className="space-y-2">
          {requirement("Personal email ownership", personalEmailVerified, personalEmailVerified ? "Existing Stage 1 or completed onboarding email OTP evidence" : "Authorized HR can send a one-time code from this workspace")}
          {requirement("Stage 8 hiring authorization", finalApproved)}
          {requirement("Accepted contractual start terms", Boolean(term))}
          {requirement("Company mailbox assigned", Boolean(companyEmail))}
          {requirement("Company mailbox access confirmed", mailboxVerified, employee.mailboxVerifiedAt?.toLocaleString())}
          {requirement("Contractual start reached", startReached, term ? formatEmploymentStart(term) : undefined)}
          {requirement("Employee activation recorded", Boolean(activationRecord?.employeeActivatedAt), activationRecord?.employeeActivatedAt?.toLocaleString())}
        </ul>
        {activationResult && <p role="status">{activationOutcome(activationResult)}</p>}
        {activationAttempts.length > 0 && <div><h3 className="font-semibold">Latest activation attempts</h3><ul>{activationAttempts.map((attempt, index) => <li key={`${attempt.startedAt.toISOString()}-${index}`}>{attempt.startedAt.toLocaleString()} · {attempt.source} · {attempt.status} · {activationAttemptSummary(attempt.status, attempt.reasonCode)} · {attempt.actor?.email ?? "System"}</li>)}</ul></div>}
        {employee.user?.lastLoginAt && <p>Last successful HRMS sign-in: {employee.user.lastLoginAt.toLocaleString()}</p>}
      </section>

      <section className="rounded-xl border p-5"><h2 className="text-xl font-bold">Communication history</h2>
        <ul className="mt-3 space-y-2">{communications.map(message => <li key={message.id} className="border-b pb-2"><strong>{message.template}</strong> · {message.recipient} · {messageStatus(message.status, message.holdReason)} · Created {message.createdAt.toLocaleString()}{message.providerAcceptedAt ? ` · Provider accepted ${message.providerAcceptedAt.toLocaleString()}` : ""}{message.deliveredAt ? ` · Recipient server delivery ${message.deliveredAt.toLocaleString()}` : ""}</li>)}</ul>
        {!communications.length && <p>No employee setup or account communications recorded.</p>}
      </section>
      <section className="rounded-xl border p-5"><h2 className="text-xl font-bold">HRMS invitation history</h2><p>Invitation creation is not proof of delivery or account-security completion.</p>
        <ul>{invitations.map(invitation => <li key={invitation.id} className="border-b py-2">{invitation.createdAt.toLocaleString()} · {invitation.archivedAt ? "Archived" : invitation.status} · Issued by {invitation.createdBy.email} · {invitation.usedAt ? `Accepted ${invitation.usedAt.toLocaleString()}` : `Expires ${invitation.expiresAt.toLocaleString()}`}
          {canIssueInvitation && !invitation.usedAt && !invitation.archivedAt && invitation.status === "ACTIVE" && <form action={sendLinkedInvitationAction} className="mt-2"><input type="hidden" name="applicationId" value={id} /><input type="hidden" name="employeeId" value={employee.id} /><input type="hidden" name="replaceInvitationId" value={invitation.id} /><button className="btn btn-secondary">Replace outstanding invitation</button></form>}
          {invitation.usedAt && <p className="text-sm">Invitation accepted. Sign in or use password recovery; do not issue another invitation.</p>}
          {!mailboxVerified && !invitation.usedAt && <p className="text-sm">Replacement is blocked until assigned HR confirms access to the verified company mailbox.</p>}
        </li>)}</ul>
        {!invitations.length && <p>No HRMS invitations recorded.</p>}
      </section>
    </> : <section className="rounded-xl border p-5"><h2 className="text-xl font-bold">Employee conversion is not complete</h2><p>Finish the approved existing Stage 8 workflow first. This workspace never creates a second employee record or repeats final hiring approval.</p></section>}
    <a href={`/hr/recruitment/${id}`}>Back to application history</a>
    {employee && auth.permissions.has("employee.read_all") && <a href={`/hr/admin/employees/${employee.id}`}>Open linked employee profile</a>}
  </section>;
}
