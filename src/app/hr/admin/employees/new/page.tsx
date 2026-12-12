import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/hr/permissions/authorize";
import { provisioningPayloadSchema, provisioningReadiness } from "@/lib/hr/employees/provisioning";
import { EmployeeProvisioningWizard } from "@/components/EmployeeProvisioningWizard";
import { createBasicEmployeeRecordAction } from "./actions";

export default async function NewEmployeePage({ searchParams }: { searchParams: Promise<{ draft?: string; step?: string; saved?: string }> }) {
  const auth = await requirePermission("employee.create");
  const params = await searchParams;
  const drafts = await prisma.hrEmployeeProvisioningDraft.findMany({ where: { organizationId: auth.user.organizationId, status: { in: ["DRAFT", "PENDING_APPROVAL"] } }, orderBy: { updatedAt: "desc" }, take: 20 });
  if (!params.draft) return <main>
    <h1 className="text-3xl font-bold">Create employee record</h1>
    <p className="mt-2 text-slate-600">Save a draft employee record. Account access is managed separately.</p>
    <form action={createBasicEmployeeRecordAction} className="mt-6 grid gap-3 sm:grid-cols-2">
      <label>Legal first name<input className="input w-full" name="legalFirstName" maxLength={80} required /></label>
      <label>Last name<input className="input w-full" name="lastName" maxLength={80} required /></label>
      <label>Middle name<input className="input w-full" name="middleName" maxLength={80} /></label>
      <label>Preferred name<input className="input w-full" name="preferredName" maxLength={80} /></label>
      <label>Personal email<input className="input w-full" name="personalEmail" type="email" maxLength={180} /></label>
      <label>Phone<input className="input w-full" name="phone" type="tel" maxLength={40} /></label>
      <label>Hire date<input className="input w-full" name="hireDate" type="date" required /></label>
      <button className="btn btn-primary">Save employee draft</button>
    </form>
    {drafts.length > 0 && <section className="mt-8 rounded-2xl bg-white p-5">
      <h2 className="font-bold">Existing provisioning drafts</h2>
      <div className="mt-3 space-y-2">{drafts.map(draft => <a className="block rounded-xl border p-3 hover:border-teal-500" href={`?draft=${draft.id}&step=${draft.currentStep}`} key={draft.id}>{draft.status} · {draft.readinessScore}% ready · updated {draft.updatedAt.toLocaleString()}</a>)}</div>
    </section>}
  </main>;
  const draft = drafts.find(({ id }) => id === params.draft);
  if (!draft) throw new Error("Provisioning draft is unavailable.");
  const payload = provisioningPayloadSchema.parse(draft.payload);
  const [departments, teams, positions, managers, templates] = await Promise.all([
    prisma.hrDepartment.findMany({ where: { organizationId: auth.user.organizationId, status: "ACTIVE" }, orderBy: { name: "asc" } }),
    prisma.hrTeam.findMany({ where: { organizationId: auth.user.organizationId, status: "ACTIVE" }, include: { department: true }, orderBy: { name: "asc" } }),
    prisma.hrPosition.findMany({ where: { organizationId: auth.user.organizationId, status: "ACTIVE", lifecycleStatus: { in: ["OPEN", "PARTIALLY_FILLED"] } }, include: { department: true }, orderBy: { title: "asc" } }),
    prisma.hrEmployee.findMany({ where: { organizationId: auth.user.organizationId, employmentStatus: { in: ["ACTIVE", "ON_LEAVE"] } }, orderBy: [{ lastName: "asc" }] }),
    prisma.hrLifecycleTemplate.findMany({ where: { organizationId: auth.user.organizationId, type: "ONBOARDING", active: true }, orderBy: [{ name: "asc" }, { version: "desc" }] }),
  ]);
  const readiness = provisioningReadiness(payload, { requireManager: managers.length > 0 });
  return <EmployeeProvisioningWizard draft={{ id: draft.id, status: draft.status, createdById: draft.createdById }} payload={payload} step={Math.min(8, Math.max(1, Number(params.step) || draft.currentStep))} score={readiness.score} checks={readiness.checks} actorId={auth.user.id}
    departments={departments.map(item => ({ id: item.id, label: item.name }))} teams={teams.map(item => ({ id: item.id, label: `${item.department.name} · ${item.name}` }))} positions={positions.map(item => ({ id: item.id, label: `${item.department.name} · ${item.title}` }))} managers={managers.map(item => ({ id: item.id, label: `${item.legalFirstName} ${item.lastName}` }))} templates={templates.map(item => ({ id: item.id, label: `${item.name} v${item.version}` }))} />;
}
