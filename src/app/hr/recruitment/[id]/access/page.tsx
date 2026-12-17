import { prisma } from "@/lib/prisma";
import { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";
import { activateLinkedEmployeeAction, confirmCompanyMailboxAccessAction, sendCompanyMailboxSetupAction, sendLinkedInvitationAction, reconcileEmploymentAction, requestPersonalEmailVerificationAction } from "./actions";
import { ReviewedFlowForm } from "./ReviewedFlowForm";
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

function activationOutcome(result?: string) {
  if (!result) return null;
  if (["ACTIVATED", "ALREADY_ACTIVE"].includes(result)) return "Employee activation is complete.";
  if (result === "BUSY") return "An activation check is already running. The scheduled worker will retry.";
  if (result === "RETRY") return "A temporary activation problem occurred. The scheduled worker will retry automatically.";
  if (result === "REVIEW_REQUIRED" || result === "BLOCKED") return "Activation is waiting on an outstanding requirement. Review the readiness items and latest attempt below.";
  return activationReason(result);
}

export default async function EmployeeAccessPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ activation?: string; employment?: string; reason?: string; emailVerification?: string; expires?: string }> }) {
  const auth = await requireAuthenticatedUser();
  if (auth.user.status !== "ACTIVE" || (!auth.roles.includes("HR_ADMIN") && !auth.roles.includes("ADMIN"))) throw new Error("Active HR or administrator access is required to view employee setup history.");
  const isPrimaryAdministrator = auth.user.isPrimaryAdmin && auth.roles.includes("ADMIN");
  const { id } = await params;
  const { activation: activationResult, employment: employmentResult, reason: employmentReason, emailVerification: emailVerificationResult, expires } = await searchParams;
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

  return <main className="mx-auto max-w-4xl space-y-6 p-6">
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
        <h2 className="text-xl font-bold">Company mailbox onboarding</h2>
        <p>HRMS manages onboarding for an existing mailbox. It does not create mailboxes or manage email hosting.</p>
        <p><strong>Assigned company email:</strong> {employee.companyEmail ?? "Not assigned"} · {mailboxVerified ? `Verified ${employee.mailboxVerifiedAt?.toLocaleString()} by ${employee.mailboxVerifiedBy?.email ?? "HR reviewer"}` : "Mailbox access not verified"}</p>
        {canInvite && personalEmailVerified && <form action={sendCompanyMailboxSetupAction} className="grid gap-3 rounded-lg bg-slate-50 p-4">
          <h3 className="font-semibold">Assign mailbox and send setup instructions to verified personal email</h3>
          <input type="hidden" name="employeeId" value={employee.id} /><input type="hidden" name="applicationId" value={id} />
          <label className="grid gap-1">Company email<input className="input" name="companyEmail" type="email" defaultValue={employee.companyEmail ?? ""} required aria-describedby="company-email-help" /></label><p id="company-email-help" className="text-sm">Use the employee's authorized @zentricanalytics.com address.</p>
          <label className="grid gap-1">Company mailbox login URL<input className="input" name="loginUrl" type="url" defaultValue={employee.mailboxLoginUrl ?? ""} placeholder="Company-provided HTTPS login page" required /></label>
          <label className="grid gap-1">Provider-issued secure setup link<input className="input" name="secureSetupLink" type="url" placeholder="One-time HTTPS link from the mailbox provider" required /></label>
          <label className="grid gap-1">Additional setup instructions<textarea className="input min-h-24" name="instructions" defaultValue={employee.mailboxInstructions ?? ""} required maxLength={1000} aria-describedby="mailbox-instructions-help" /></label>
          <p id="mailbox-instructions-help" className="text-sm">The secure link must use the mailbox login host. It is encrypted in the outbox and is not saved in the employee profile or audit history. Never enter a password, one-time code or token in the instructions.</p>
          <button className="btn btn-primary">Send company mailbox setup email</button>
        </form>}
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
        <h2 className="text-xl font-bold">HRMS account and activation readiness</h2>
        <ul className="space-y-2">
          {requirement("Personal email ownership", personalEmailVerified, personalEmailVerified ? "Existing Stage 1 or completed onboarding email OTP evidence" : "Authorized HR can send a one-time code from this workspace")}
          {requirement("Stage 8 hiring authorization", finalApproved)}
          {requirement("Accepted contractual start terms", Boolean(term))}
          {requirement("Company mailbox assigned", Boolean(companyEmail))}
          {requirement("Company mailbox access confirmed", mailboxVerified, employee.mailboxVerifiedAt?.toLocaleString())}
          {requirement("HRMS invitation accepted", invitationAccepted)}
          {requirement("Company email verified", emailVerified)}
          {requirement("Password established", Boolean(employee.user?.passwordHash))}
          {requirement("HRMS MFA enabled", Boolean(employee.user?.mfaEnabled && employee.user.mfaSecretEncrypted))}
          {requirement("Contractual start reached", startReached, term ? formatEmploymentStart(term) : undefined)}
          {requirement("Employee activation recorded", Boolean(activationRecord?.employeeActivatedAt), activationRecord?.employeeActivatedAt?.toLocaleString())}
        </ul>
        <p>Invitation, password and MFA setup prepare an account; they do not activate employment. The scheduler reevaluates eligible records every five minutes and retries blocked readiness on a bounded backoff.</p>
        {canInvite && employee.companyEmail && mailboxVerified && invitations.length === 0 && <form action={sendLinkedInvitationAction}><input type="hidden" name="employeeId" value={employee.id} /><button className="btn btn-primary">Issue HRMS invitation to verified company email</button></form>}
        {canManuallyActivate && ["PRE_HIRE", "READY_FOR_START"].includes(employee.employmentStatus) && <form action={activateLinkedEmployeeAction}><input type="hidden" name="applicationId" value={id} /><button className="btn btn-secondary">Activate employee manually (authorized recovery)</button></form>}
        {activationResult && <p role="status">{activationOutcome(activationResult)}</p>}
        {activationAttempts.length > 0 && <div><h3 className="font-semibold">Latest activation attempts</h3><ul>{activationAttempts.map((attempt, index) => <li key={`${attempt.startedAt.toISOString()}-${index}`}>{attempt.startedAt.toLocaleString()} · {attempt.source} · {attempt.status} · {activationReason(attempt.reasonCode)} · {attempt.actor?.email ?? "System"}</li>)}</ul></div>}
        {employee.user?.lastLoginAt && <p>Last successful HRMS sign-in: {employee.user.lastLoginAt.toLocaleString()}</p>}
      </section>

      <section className="rounded-xl border p-5"><h2 className="text-xl font-bold">Communication history</h2>
        <ul className="mt-3 space-y-2">{communications.map(message => <li key={message.id} className="border-b pb-2"><strong>{message.template}</strong> · {message.recipient} · {messageStatus(message.status, message.holdReason)} · Created {message.createdAt.toLocaleString()}{message.providerAcceptedAt ? ` · Provider accepted ${message.providerAcceptedAt.toLocaleString()}` : ""}{message.deliveredAt ? ` · Recipient server delivery ${message.deliveredAt.toLocaleString()}` : ""}</li>)}</ul>
        {!communications.length && <p>No employee setup or account communications recorded.</p>}
      </section>
      <section className="rounded-xl border p-5"><h2 className="text-xl font-bold">HRMS invitation history</h2><p>Invitation creation is not proof of delivery or account-security completion.</p>
        <ul>{invitations.map(invitation => <li key={invitation.id} className="border-b py-2">{invitation.createdAt.toLocaleString()} · {invitation.archivedAt ? "Archived" : invitation.status} · Issued by {invitation.createdBy.email} · {invitation.usedAt ? `Accepted ${invitation.usedAt.toLocaleString()}` : `Expires ${invitation.expiresAt.toLocaleString()}`}
          {canInvite && !invitation.usedAt && !invitation.archivedAt && ["ACTIVE", "REVOKED"].includes(invitation.status) && mailboxVerified && <form action={sendLinkedInvitationAction} className="mt-2"><input type="hidden" name="employeeId" value={employee?.id} /><input type="hidden" name="replaceInvitationId" value={invitation.id} /><button className="btn btn-secondary">Replace with a new single-use invitation</button></form>}
          {canInvite && !invitation.usedAt && !invitation.archivedAt && ["ACTIVE", "REVOKED"].includes(invitation.status) && !mailboxVerified && <p className="text-sm">Replacement is blocked until assigned HR confirms access to the verified company mailbox. Complete that step above first.</p>}
        </li>)}</ul>
        {!invitations.length && <p>No HRMS invitations recorded.</p>}
      </section>
    </> : <section className="rounded-xl border p-5"><h2 className="text-xl font-bold">Employee conversion is not complete</h2><p>Finish the approved existing Stage 8 workflow first. This workspace never creates a second employee record or repeats final hiring approval.</p></section>}
    <a href={`/hr/recruitment/${id}`}>Back to application history</a>
    {employee && auth.permissions.has("employee.read_all") && <a href={`/hr/admin/employees/${employee.id}`}>Open linked employee profile</a>}
  </main>;
}
