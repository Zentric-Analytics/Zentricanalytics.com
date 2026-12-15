import { forbidden } from "next/navigation";
import { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";
import { prisma } from "@/lib/prisma";
import { createDepartmentAction, createJobPositionAction, updateDepartmentAction, updateJobPositionAction } from "./actions";
import { LegacyVacancyClassificationForm } from "./LegacyVacancyClassificationForm";

export default async function OrganizationDirectoryPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const auth = await requireAuthenticatedUser();
  if (!auth.user.isPrimaryAdmin || !auth.roles.includes("ADMIN")) forbidden();
  const [params, departments, legacyVacancies, activePositions] = await Promise.all([
    searchParams,
    prisma.hrDepartment.findMany({ where: { organizationId: auth.user.organizationId }, include: {
      positions: { orderBy: { name: "asc" }, include: { _count: { select: { vacancies: true, employees: true, offerVersions: true } } } },
      _count: { select: { vacancies: true, employees: true, positions: true } },
    }, orderBy: [{ active: "desc" }, { name: "asc" }] }),
    prisma.hrVacancy.findMany({ where: { organizationId: auth.user.organizationId, departmentId: null, jobPositionId: null }, select: { id: true, title: true, vacancyNumber: true }, orderBy: { createdAt: "asc" } }),
    prisma.hrJobPosition.findMany({ where: { organizationId: auth.user.organizationId, active: true, department: { active: true } }, include: { department: { select: { name: true } } }, orderBy: [{ department: { name: "asc" } }, { name: "asc" }] }),
  ]);
  const messages: Record<string, string> = {
    primary_admin_required: "Only the primary administrator can manage the organization directory.",
    duplicate_department: "A department with that normalized name already exists.",
    duplicate_position: "A position with that normalized name already exists in this department.",
    department_name_required: "Enter a department name.",
    position_fields_required: "Choose an active department and enter a position name.",
    position_name_too_short: "Position names must contain at least two characters so they can be used in employment offers.",
    department_saved: "Department created.", department_updated: "Department updated.",
    position_saved: "Job position created.", position_updated: "Job position updated.",
    department_save_failed: "Department could not be saved. Check the values and retry.",
    department_update_failed: "Department could not be updated. Reload and retry.",
    position_save_failed: "Job position could not be saved. Check the values and retry.",
    position_update_failed: "Job position could not be updated. Reload and retry.",
    classification_fields_required: "Choose an active position and enter a reason of at least 10 characters.",
    classification_failed: "The legacy vacancy changed or the selected position is no longer active. Reload and retry.",
    vacancy_classified: "The vacancy was classified. Its public title and historical offer terms were not changed.",
  };
  return <main className="mx-auto max-w-6xl space-y-7 p-4 sm:p-6">
    <header><p className="text-sm font-semibold uppercase tracking-wide text-blue-700">Primary administrator</p><h1 className="mt-1 text-3xl font-bold">Departments and job positions</h1><p className="mt-2 max-w-3xl text-sm text-slate-600">Maintain the reusable organizational directory used by vacancies and employee records. Hiring teams remain separate. Existing records are preserved, and no illustrative departments or positions have been preloaded.</p></header>
    {params.error || params.success ? <p role={params.error ? "alert" : "status"} className={`rounded-xl border p-3 text-sm ${params.error ? "border-red-200 bg-red-50 text-red-900" : "border-green-200 bg-green-50 text-green-900"}`}>{messages[params.error ?? params.success ?? ""] ?? "The request could not be completed."}</p> : null}
    <section className="grid gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm md:grid-cols-2">
      <form action={createDepartmentAction} className="space-y-3"><h2 className="text-lg font-bold">Add department</h2><label className="block text-sm font-semibold">Department name<input className="input mt-1 w-full" name="name" maxLength={100} required /></label><label className="block text-sm font-semibold">Description (optional)<textarea className="input mt-1 w-full" name="description" maxLength={500} rows={2} /></label><button className="btn btn-primary">Create department</button></form>
      <form action={createJobPositionAction} className="space-y-3"><h2 className="text-lg font-bold">Add job position</h2><label className="block text-sm font-semibold">Active department<select className="input mt-1 w-full" name="departmentId" required defaultValue=""><option value="" disabled>Select department</option>{departments.filter(item => item.active).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label className="block text-sm font-semibold">Position name<input className="input mt-1 w-full" name="name" minLength={2} maxLength={100} required /></label><label className="block text-sm font-semibold">Description (optional)<textarea className="input mt-1 w-full" name="description" maxLength={500} rows={2} /></label><button className="btn btn-primary" disabled={!departments.some(item => item.active)}>Create position</button></form>
    </section>
    <section className="space-y-4"><div><h2 className="text-xl font-bold">Organization directory</h2><p className="text-sm text-slate-600">Deactivate records to prevent new use while preserving historical links.</p></div>
      {departments.length ? departments.map(department => <article key={department.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <form action={updateDepartmentAction} className="grid gap-3 md:grid-cols-[1fr_1fr_auto_auto] md:items-end"><input type="hidden" name="id" value={department.id} /><label className="text-sm font-semibold">Department<input className="input mt-1 w-full" name="name" defaultValue={department.name} maxLength={100} required /></label><label className="text-sm font-semibold">Description<input className="input mt-1 w-full" name="description" defaultValue={department.description ?? ""} maxLength={500} /></label><label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" name="active" defaultChecked={department.active} /> Active</label><button className="btn btn-secondary">Save</button></form>
        <p className="mt-2 text-xs text-slate-500">{department._count.positions} positions · {department._count.vacancies} vacancies · {department._count.employees} employees</p>
        <div className="mt-4 space-y-3 border-t border-slate-100 pt-4">{department.positions.length ? department.positions.map(position => { const referenced = Boolean(position._count.vacancies || position._count.employees || position._count.offerVersions); return <form action={updateJobPositionAction} key={position.id} className="grid gap-3 rounded-xl bg-slate-50 p-3 md:grid-cols-[1fr_1fr_1fr_auto_auto] md:items-end"><input type="hidden" name="id" value={position.id} /><label className="text-sm font-semibold">Job position<input className="input mt-1 w-full" name="name" defaultValue={position.name} minLength={2} maxLength={100} required /></label><label className="text-sm font-semibold">Description<input className="input mt-1 w-full" name="description" defaultValue={position.description ?? ""} maxLength={500} /></label><label className="text-sm font-semibold">Department<select className="input mt-1 w-full" name={referenced ? undefined : "departmentId"} defaultValue={department.id} disabled={referenced}>{departments.filter(item => item.active || item.id === department.id).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>{referenced ? <><input type="hidden" name="departmentId" value={department.id} /><span className="mt-1 block text-xs text-slate-500">Department is fixed while linked to vacancies, offers, or employees.</span></> : null}</label><label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" name="active" defaultChecked={position.active} /> Active</label><button className="btn btn-secondary">Save</button><p className="text-xs text-slate-500 md:col-span-5">{position._count.vacancies} vacancies · {position._count.offerVersions} offers · {position._count.employees} employees</p></form>; }) : <p className="text-sm text-slate-500">No positions in this department yet.</p>}</div>
      </article>) : <p className="rounded-xl border border-dashed p-6 text-sm text-slate-600">No departments have been created. The directory intentionally starts empty.</p>}
    </section>
    {legacyVacancies.length ? <section className="rounded-2xl border border-amber-200 bg-white p-4"><h2 className="text-xl font-bold">Legacy vacancy classification</h2><p className="mt-1 text-sm text-slate-600">This records current administrative placement separately. It does not rewrite public titles, accepted offers, signed agreements, or candidate progress. No records are classified automatically.</p>{legacyVacancies.map(vacancy => <article key={vacancy.id} className="mt-4 border-t border-slate-100 pt-4"><p className="font-semibold">{vacancy.vacancyNumber} · {vacancy.title}</p>{activePositions.length ? <LegacyVacancyClassificationForm vacancyId={vacancy.id} positions={activePositions.map(position => ({ id: position.id, departmentId: position.departmentId, name: position.name, departmentName: position.department.name }))} /> : <p className="mt-2 text-sm text-slate-500">Create an active department and position first.</p>}</article>)}</section> : null}
  </main>;
}
