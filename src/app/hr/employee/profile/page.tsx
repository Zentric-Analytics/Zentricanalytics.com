import { formatEmploymentStart } from "@/lib/hr/recruitment/employment-start";
import { prisma } from "@/lib/prisma";
import { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";
import { updateSelfProfileAction } from "./actions";
import { storedUtcDate } from '@/lib/hr/core/effective-display';

export default async function EmployeeProfilePage() {
  const auth = await requireAuthenticatedUser();
  if (!auth.user.employee) throw new Error("An employee profile is required.");
  const employee = await prisma.hrEmployee.findFirstOrThrow({
    where: { id: auth.user.employee.id, organizationId: auth.user.organizationId },
    include: {
      department: true,
      jobPosition: true,
      addresses: { orderBy: [{ isPrimary: "desc" }, { createdAt: "desc" }] },
      emergencyContacts: { orderBy: [{ isPrimary: "desc" }, { createdAt: "desc" }] },
      statusHistory: { orderBy: { effectiveAt: "desc" } },
    },
  });
  const offer = employee.recruitmentApplicationId ? await prisma.hrRecruitmentOffer.findFirst({
    where: { organizationId: employee.organizationId, applicationId: employee.recruitmentApplicationId, status: "ACCEPTED" },
    select: { acceptedVersion: true },
  }) : null;
  const terms = offer?.acceptedVersion;
  return <main><h1 className="text-3xl font-bold">My profile</h1><p className="mt-2 text-slate-600">Your complete employment record and self-service contact details.</p>
    <div className="mt-6 grid gap-5 lg:grid-cols-2">
      <section className="rounded-2xl bg-white p-5"><h2 className="font-bold">Identity and employment</h2><dl className="mt-4 grid grid-cols-[minmax(8rem,auto)_1fr] gap-x-4 gap-y-2 text-sm"><dt>Employee number</dt><dd>{employee.employeeNumber}</dd><dt>Legal name</dt><dd>{employee.legalFirstName} {employee.middleName} {employee.lastName}</dd><dt>Company email</dt><dd className="break-all">{employee.companyEmail ?? "—"}</dd><dt>Status</dt><dd>{employee.employmentStatus}</dd>{terms ? <>
        <dt>Department</dt><dd>{employee.department?.name ?? terms.departmentNameSnapshot ?? "—"}</dd>
        <dt>Job position</dt><dd>{employee.jobPosition?.name ?? terms.jobPositionNameSnapshot ?? terms.positionTitle}</dd>
        <dt>Role</dt><dd>{terms.positionTitle}</dd>
        {terms.employerName && <><dt>Employer</dt><dd>{terms.employerName}</dd></>}
        {terms.location && <><dt>Workplace</dt><dd>{terms.location}</dd></>}
        <dt>Agreed start</dt><dd>{formatEmploymentStart(terms)}</dd>
      </> : <><dt>Department</dt><dd>{employee.department?.name ?? "—"}</dd><dt>Job position</dt><dd>{employee.jobPosition?.name ?? "—"}</dd><dt>Hire date (UTC)</dt><dd>{storedUtcDate(employee.hireDate)}</dd></>}</dl></section>
      <section className="rounded-2xl bg-white p-5"><h2 className="font-bold">Contact details</h2><form action={updateSelfProfileAction} className="mt-4 grid gap-3"><label className="text-sm font-semibold">Preferred name<input className="input mt-1" name="preferredName" defaultValue={employee.preferredName ?? ""} /></label><label className="text-sm font-semibold">Personal email<input className="input mt-1" name="personalEmail" type="email" defaultValue={employee.personalEmail ?? ""} /></label><label className="text-sm font-semibold">Preferred notification email<input className="input mt-1" name="preferredNotificationEmail" type="email" defaultValue={employee.preferredNotificationEmail ?? ""} /></label><label className="text-sm font-semibold">Phone<input className="input mt-1" name="phone" defaultValue={employee.phone ?? ""} /></label><button className="btn btn-primary">Save contact details</button></form></section>
      <section className="rounded-2xl bg-white p-5"><h2 className="font-bold">Addresses</h2><div className="mt-3 space-y-3 text-sm">{employee.addresses.map((address) => <address className="not-italic" key={address.id}><strong>{address.type}{address.isPrimary ? " · Primary" : ""}</strong><br />{address.line1}{address.line2 ? <><br />{address.line2}</> : null}<br />{address.city}{address.state ? `, ${address.state}` : ""} {address.postalCode}<br />{address.country}</address>)}{!employee.addresses.length && <p className="text-slate-500">No address recorded.</p>}</div></section>
      <section className="rounded-2xl bg-white p-5"><h2 className="font-bold">Emergency contacts</h2><div className="mt-3 space-y-3 text-sm">{employee.emergencyContacts.map((contact) => <p key={contact.id}><strong>{contact.fullName}</strong> · {contact.relationship}<br />{contact.phone}{contact.email ? ` · ${contact.email}` : ""}</p>)}{!employee.emergencyContacts.length && <p className="text-slate-500">No emergency contact recorded.</p>}</div></section>
    </div>
    <section className="mt-5 rounded-2xl bg-white p-5"><h2 className="font-bold">Employment timeline</h2><ol className="mt-4 border-l-2 border-slate-200 pl-5">{[
      ...employee.statusHistory.map((item) => ({ id: `status-${item.id}`, at: item.effectiveAt, title: item.newStatus, detail: item.reason })),
    ].sort((a, b) => b.at.getTime() - a.at.getTime()).map((item) => <li className="relative mb-5 text-sm" key={item.id}><span className="absolute -left-[1.7rem] top-1 h-3 w-3 rounded-full bg-indigo-600" /><p className="font-semibold">{item.title}</p><p className="text-slate-600">{storedUtcDate(item.at)} UTC · {item.detail}</p></li>)}</ol></section>
  </main>;
}
