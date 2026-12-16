import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { storedUtcDate } from "@/lib/hr/core/effective-display";
import { formatEmploymentStart } from "@/lib/hr/recruitment/employment-start";
import { unsealHrCredential } from "@/lib/hr/auth/crypto";
import { requirePermission } from "@/lib/hr/permissions/authorize";
import { isPrimaryAdministrator } from "@/lib/hr/permissions/primary-admin";
import { ConfirmSubmitButton } from "@/components/ConfirmSubmitButton";
import {
  addEmergencyContactAction,
  addEmployeeAddressAction,
  archiveEmployeeAction,
  saveEmployeeIdentifierAction,
  endEmploymentAction,
  updateEmployeeProfileAction,
} from "../actions";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return <><dt className="font-semibold">{label}</dt><dd className="break-all">{children ?? "—"}</dd></>;
}

export default async function EmployeeProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const auth = await requirePermission("employee.read_all");
  const { id } = await params;
  const primary = isPrimaryAdministrator({ ...auth.user, roles: auth.roles });
  const employee = await prisma.hrEmployee.findFirst({
    where: { id, organizationId: auth.user.organizationId },
    include: {
      department: true,
      jobPosition: true,
      addresses: true,
      emergencyContacts: true,
      identifiers: true,
      statusHistory: { include: { changedBy: { select: { email: true } } }, orderBy: { effectiveAt: "desc" } },
      user: { include: { roles: { where: { revokedAt: null }, include: { role: true } } } },
      documents: { where: { retentionStatus: "ACTIVE", archivedAt: null } },
    },
  });
  if (!employee) notFound();
  const acceptedOffer = employee.recruitmentApplicationId ? await prisma.hrRecruitmentOffer.findFirst({
    where: { organizationId: auth.user.organizationId, applicationId: employee.recruitmentApplicationId, status: "ACCEPTED" },
    include: { acceptedVersion: true },
  }) : null;
  const contractualStart = acceptedOffer?.acceptedVersion ? formatEmploymentStart(acceptedOffer.acceptedVersion) : null;
  const mayReadSensitive = auth.permissions.has("document.read_sensitive");
  const mayReadAudit = auth.permissions.has("audit.read");
  const auditHistory = mayReadAudit ? await prisma.hrAuditEvent.findMany({
    where: { organizationId: auth.user.organizationId, OR: [
      { entityType: "HrEmployee", entityId: employee.id },
      ...(employee.userId ? [{ entityType: "HrUser", entityId: employee.userId }] : []),
      ...(employee.recruitmentApplicationId ? [{ entityType: "JobApplication", entityId: employee.recruitmentApplicationId }] : []),
    ] },
    select: { id: true, createdAt: true, action: true, reason: true, actor: { select: { email: true } } },
    orderBy: { createdAt: "desc" }, take: 50,
  }) : [];

  return <>
    <h1 className="text-3xl font-bold">{employee.legalFirstName} {employee.middleName} {employee.lastName}</h1>
    <p className="mt-2 font-mono text-slate-600">{employee.employeeNumber}</p>

    {mayReadAudit && <section id="audit-history" className="mt-5 rounded-2xl bg-white p-5">
      <h2 className="text-lg font-bold">Linked employee and account history</h2>
      <p>Latest 50 recorded actions across this employee, their account and original application. Passwords and message bodies are not shown.</p>
      <ol>{auditHistory.map(event => <li key={event.id}>{event.createdAt.toLocaleString()} · {event.action} · {event.actor?.email ?? "System"}{event.action.startsWith("hr.recruitment.prehire.") && event.reason ? <p>Reason: {event.reason}</p> : null}</li>)}</ol>
      {!auditHistory.length && <p>No matching audit events recorded.</p>}
    </section>}
    <div className="mt-6 grid gap-5 lg:grid-cols-2">
      <section className="rounded-2xl bg-white p-5">
        <h2 className="text-lg font-bold">Personal and employment information</h2>
        <dl className="mt-4 grid grid-cols-[minmax(9rem,auto)_1fr] gap-x-4 gap-y-3 text-sm">
          <Row label="Preferred name">{employee.preferredName}</Row>
          <Row label="Company email">{employee.companyEmail}</Row>
          <Row label="Company email status">{employee.companyEmailStatus}</Row>
          <Row label="Personal email">{employee.personalEmail}</Row>
          <Row label="Preferred notification email">{employee.preferredNotificationEmail}</Row>
          <Row label="Phone">{employee.phone}</Row>
          <Row label="Hire date">{contractualStart ?? storedUtcDate(employee.hireDate)}</Row>
          <Row label="Start date">{contractualStart ?? storedUtcDate(employee.startDate)}</Row>
          <Row label="Department">{employee.department?.name}</Row>
          <Row label="Job position">{employee.jobPosition?.name}</Row>
          <Row label="Work mode">{employee.workMode}</Row>
          <Row label="Status">{employee.employmentStatus}</Row>
          <Row label="Recruitment link">{employee.recruitmentApplicationId ? <a className="underline" href={`/hr/recruitment/${employee.recruitmentApplicationId}`}>Open complete application and stage history</a> : "Direct employee record"}</Row>
        </dl>
        <details className="mt-5">
          <summary className="cursor-pointer font-semibold text-teal-700">Edit profile</summary>
          <p className="mt-2 text-sm text-slate-600">The labels below identify each field. Accepted contractual information and recruitment-linked status are read-only here and remain governed by the recruitment workflow.</p>
          <form action={updateEmployeeProfileAction} className="mt-3 grid gap-4">
            <input type="hidden" name="employeeId" value={employee.id} />
            <label className="grid gap-1">Employee number<input className="input" name="employeeNumber" defaultValue={employee.employeeNumber} readOnly={Boolean(employee.recruitmentApplicationId)} required /></label>
            <label className="grid gap-1">Legal first name<input className="input" name="legalFirstName" defaultValue={employee.legalFirstName} required /></label>
            <label className="grid gap-1">Middle name<input className="input" name="middleName" defaultValue={employee.middleName ?? ""} /></label>
            <label className="grid gap-1">Last name<input className="input" name="lastName" defaultValue={employee.lastName} required /></label>
            <label className="grid gap-1">Preferred name<input className="input" name="preferredName" defaultValue={employee.preferredName ?? ""} /></label>
            <label className="grid gap-1">Company email<input className="input" name="companyEmail" type="email" defaultValue={employee.companyEmail ?? ""} readOnly={Boolean(employee.recruitmentApplicationId)} /></label>
            <label className="grid gap-1">Company email status<select className="input" name="companyEmailStatus" disabled={Boolean(employee.recruitmentApplicationId)} defaultValue={employee.companyEmailStatus}><option>PENDING</option><option>ACTIVE</option><option>SUSPENDED</option><option>DISABLED</option></select></label>
            <label className="grid gap-1">Personal email<input className="input" name="personalEmail" type="email" defaultValue={employee.personalEmail ?? ""} /></label>
            <label className="grid gap-1">Preferred notification email<input className="input" name="preferredNotificationEmail" type="email" defaultValue={employee.preferredNotificationEmail ?? ""} /></label>
            <label className="grid gap-1">Phone number<input className="input" name="phone" defaultValue={employee.phone ?? ""} /></label>
            <label className="grid gap-1">Hire date<input className="input" name="hireDate" disabled={Boolean(employee.recruitmentApplicationId)} type="date" defaultValue={employee.hireDate?.toISOString().slice(0, 10) ?? ""} required /></label>
            <label className="grid gap-1">Start date<input className="input" name="startDate" disabled={Boolean(employee.recruitmentApplicationId)} type="date" defaultValue={employee.startDate?.toISOString().slice(0, 10) ?? ""} /></label>
            <label className="grid gap-1">Work mode<select className="input" name="workMode" disabled={Boolean(employee.recruitmentApplicationId)} defaultValue={employee.workMode ?? ""}><option value="">Choose work mode</option><option>ONSITE</option><option>HYBRID</option><option>REMOTE</option></select></label>
            <label className="grid gap-1">Employment notes<textarea className="input" name="notes" defaultValue={employee.notes ?? ""} /></label>
            <label className="grid gap-1">Employment status<select className="input" name="employmentStatus" disabled={Boolean(employee.recruitmentApplicationId)} defaultValue={employee.employmentStatus}>
              <option>DRAFT</option><option>ONBOARDING</option><option>ACTIVE</option><option>ON_LEAVE</option><option>SUSPENDED</option><option>NOTICE_PERIOD</option><option>RESIGNED</option>
            </select></label>
            <label className="grid gap-1">Reason for change<input className="input" name="reason" required /></label>
            <button className="btn btn-primary">Save profile</button>
          </form>
        </details>
      </section>

    </div>

<section className="mt-5 overflow-x-auto rounded-2xl bg-white p-5"><h2 className="text-lg font-bold">Employment status history</h2><table className="mt-4 w-full text-left text-sm"><thead><tr className="border-b"><th className="py-3">Effective</th><th>Previous</th><th>New status</th><th>Changed by</th><th>Reason</th></tr></thead><tbody>{employee.statusHistory.map((item) => <tr className="border-b last:border-0" key={item.id}><td className="py-3">{item.effectiveAt.toLocaleString()}</td><td>{item.previousStatus ?? "Initial"}</td><td>{item.newStatus}</td><td>{item.changedBy?.email ?? "System"}</td><td>{item.reason}</td></tr>)}</tbody></table>{!employee.statusHistory.length && <p className="mt-3 text-sm text-slate-500">No status transitions recorded.</p>}</section>

    <div className="mt-5 grid gap-5 lg:grid-cols-2">
      <section className="rounded-2xl bg-white p-5">
        <h2 className="text-lg font-bold">Addresses</h2>
        {employee.addresses.map((address) => <p className="mt-3 text-sm" key={address.id}><strong>{address.type}{address.isPrimary ? " (Primary)" : ""}:</strong> {address.line1}{address.line2 ? `, ${address.line2}` : ""}, {address.city}{address.state ? `, ${address.state}` : ""}, {address.country} {address.postalCode}</p>)}
        <form action={addEmployeeAddressAction} className="mt-4 grid gap-3">
          <input type="hidden" name="employeeId" value={employee.id} />
          <select className="input" name="type"><option>HOME</option><option>MAILING</option><option>EMERGENCY</option></select>
          <input className="input" name="line1" placeholder="Address line 1" required /><input className="input" name="line2" placeholder="Address line 2" />
          <input className="input" name="city" placeholder="City" required /><input className="input" name="state" placeholder="State/region" />
          <input className="input" name="postalCode" placeholder="Postal code" /><input className="input" name="country" placeholder="Country" required />
          <button className="btn btn-secondary">Add primary address</button>
        </form>
      </section>
      <section className="rounded-2xl bg-white p-5">
        <h2 className="text-lg font-bold">Emergency contacts</h2>
        {employee.emergencyContacts.map((contact) => <dl className="mt-3 grid grid-cols-[8rem_1fr] gap-2 text-sm" key={contact.id}>
          <Row label="Name">{contact.fullName}</Row><Row label="Relationship">{contact.relationship}</Row><Row label="Phone">{contact.phone}</Row><Row label="Email">{contact.email}</Row>
        </dl>)}
        <form action={addEmergencyContactAction} className="mt-4 grid gap-3">
          <input type="hidden" name="employeeId" value={employee.id} />
          <input className="input" name="fullName" placeholder="Full name" required /><input className="input" name="relationship" placeholder="Relationship" required />
          <input className="input" name="phone" placeholder="Phone" required /><input className="input" name="email" type="email" placeholder="Email" />
          <button className="btn btn-secondary">Add primary contact</button>
        </form>
      </section>
    </div>

    <div className="mt-5 grid gap-5 lg:grid-cols-2">
      <section className="rounded-2xl bg-white p-5">
        <h2 className="text-lg font-bold">Government and identity records</h2>
        {mayReadSensitive ? <>
          {employee.identifiers.map((identifier) => <dl className="mt-3 grid grid-cols-[8rem_1fr] gap-2 text-sm" key={identifier.id}>
            <Row label="Type">{identifier.type}</Row><Row label="Full value"><span className="font-mono">{unsealHrCredential(identifier.valueEncrypted)}</span></Row>
            <Row label="Country">{identifier.issuingCountry}</Row><Row label="Expires">{identifier.expiresAt?.toLocaleDateString()}</Row>
          </dl>)}
          <form action={saveEmployeeIdentifierAction} className="mt-4 grid gap-3">
            <input type="hidden" name="employeeId" value={employee.id} />
            <select className="input" name="type"><option>NATIONAL_ID</option><option>PASSPORT</option><option>TAX_ID</option><option>PENSION_ID</option><option>WORK_PERMIT</option><option>OTHER</option></select>
            <input className="input" name="value" autoComplete="off" placeholder="Full identifier" required /><input className="input" name="issuingCountry" placeholder="Issuing country" />
            <input className="input" name="expiresAt" type="date" /><button className="btn btn-primary">Save protected identifier</button>
          </form>
        </> : <p className="mt-3 text-sm text-slate-600">Protected identifiers require sensitive-document permission.</p>}
      </section>
    </div>

    {primary && auth.permissions.has("employee.update") && <section className="mt-5 rounded-2xl border border-red-200 bg-white p-5">
      <h2 className="text-lg font-bold">Employment record</h2>
      {!["TERMINATED", "ARCHIVED"].includes(employee.employmentStatus) && auth.permissions.has("user.suspend") &&
        <form action={endEmploymentAction} className="mt-4 flex gap-3">
          <input type="hidden" name="employeeId" value={employee.id} />
          <input className="input" name="reason" placeholder="Reason for ending employment" required />
          <ConfirmSubmitButton className="btn btn-secondary text-red-700" message="End employment and revoke the linked HRMS account now?">End employment</ConfirmSubmitButton>
        </form>}
      {employee.employmentStatus === "TERMINATED" && <form action={archiveEmployeeAction} className="mt-4 flex gap-3">
        <input type="hidden" name="employeeId" value={employee.id} />
        <input className="input" name="reason" placeholder="Archive reason" required />
        <ConfirmSubmitButton className="btn btn-secondary text-red-700" message="Archive this employee record and preserve its history?">Archive employee</ConfirmSubmitButton>
      </form>}
    </section>}
  </>;
}
