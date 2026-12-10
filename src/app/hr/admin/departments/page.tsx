import { OrganizationRecordForm, type OrganizationField } from "@/components/OrganizationRecordForm";
import { organizationOption, prerequisite } from "@/lib/hr/organization/form-options";
import { Building2, CircleCheck, Network, Users } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/hr/permissions/authorize";
import { archiveDepartmentWithStateAction, archiveTeamWithStateAction, createTeamWithStateAction, updateDepartmentWithStateAction } from "./actions";
import { CreateDepartmentForm } from "./CreateDepartmentForm";
import { DepartmentManageModal } from "./DepartmentManageModal";

function managementFields(id: string, label: string): OrganizationField[] {
  return [
    { name: "id", type: "hidden", label: "", defaultValue: id },
    { name: "reason", label, required: true, maxLength: 500 },
  ];
}

export default async function DepartmentsPage() {
  const auth = await requirePermission("department.manage");
  const [departments, employees] = await Promise.all([
    prisma.hrDepartment.findMany({
      where: { organizationId: auth.user.organizationId },
      include: { headEmployee: true, teams: { orderBy: { name: "asc" } }, _count: { select: { teams: true, positions: true, employeeAssignments: true } } },
      orderBy: [{ status: "asc" }, { name: "asc" }],
    }),
    prisma.hrEmployee.findMany({ where: { organizationId: auth.user.organizationId, employmentStatus: { in: ["ACTIVE", "ON_LEAVE"] } }, orderBy: [{ lastName: "asc" }, { legalFirstName: "asc" }] }),
  ]);
  const active = departments.filter(department => department.status === "ACTIVE");
  const stats = [
    { label: "Total departments", value: departments.length, icon: Building2 },
    { label: "Active departments", value: active.length, icon: CircleCheck },
    { label: "Heads assigned", value: active.filter(department => department.headEmployeeId).length, icon: Users },
    { label: "Assignment records", value: departments.reduce((sum, department) => sum + department._count.employeeAssignments, 0), icon: Network },
  ];
  return <main>
    <div className="hr-page-heading"><div><h1 className="hr-page-title">Departments</h1><p className="hr-page-subtitle">Manage organization structure without deleting historical assignments.</p></div><a className="btn btn-primary" href="#create-department">Create department</a></div>
    <div className="hr-grid-4">{stats.map(({ label, value, icon: Icon }) => <article className="hr-card hr-stat" key={label}><span className="hr-icon"><Icon /></span><div><strong>{value}</strong><p>{label}</p></div></article>)}</div>
    <section className="hr-quick-grid" id="create-department">
      <article className="hr-card hr-form-panel"><div className="hr-panel-heading"><span className="hr-icon"><Building2 /></span><div><h2>Create department</h2><p>Add a governed organization department.</p></div></div><CreateDepartmentForm /></article>
      <article className="hr-card hr-form-panel"><div className="hr-panel-heading"><span className="hr-icon"><Network /></span><div><h2>Create team</h2><p>Add a team within an active department.</p></div></div><OrganizationRecordForm action={createTeamWithStateAction} className="hr-form-grid" submitLabel="Create team" fields={[
        { name: "departmentId", label: "Department", options: active.map(item => organizationOption(item)), required: true, prerequisite: prerequisite("departments#create-department", "Create a department") },
        { name: "code", label: "Team code", required: true, maxLength: 32 },
        { name: "name", label: "Team name", required: true, maxLength: 120 },
      ]} /></article>
    </section>
    <section className="hr-card hr-register"><div className="hr-register-heading"><div><h2>Department register</h2><p>Review structure, staffing history, teams, and governed actions.</p></div><span>{departments.length} records</span></div><div className="hr-table-wrap"><table><thead><tr><th>Department</th><th>Code</th><th>Head</th><th>Positions</th><th>Assignments</th><th>Teams</th><th>Status</th><th>Actions</th></tr></thead><tbody>{departments.map(department => <tr key={department.id}><td><strong>{department.name}</strong><small>{department.description || "No description"}</small></td><td><code>{department.code}</code></td><td>{department.headEmployee ? `${department.headEmployee.legalFirstName} ${department.headEmployee.lastName}` : "Not assigned"}</td><td>{department._count.positions}</td><td>{department._count.employeeAssignments}</td><td>{department._count.teams}</td><td><span className={`hr-status ${department.status === "ACTIVE" ? "success" : "neutral"}`}>{department.status}</span></td><td><DepartmentManageModal department={{ id: department.id, name: department.name, code: department.code, description: department.description, status: department.status, head: department.headEmployee ? `${department.headEmployee.legalFirstName} ${department.headEmployee.lastName}` : "Not assigned", employees: department._count.employeeAssignments, teams: department._count.teams, positions: department._count.positions, createdAt: department.createdAt.toISOString() }} controls={<>
        <div className="hr-team-list"><strong>Teams</strong>{department.teams.length ? department.teams.map(team => <div key={team.id}>
          <span>{team.name} <small>({team.status})</small></span>
          {team.status === "ACTIVE" && <OrganizationRecordForm action={archiveTeamWithStateAction} fields={managementFields(team.id, "Archive reason")} className="hr-inline-action" submitLabel="Archive team" />}
        </div>) : <p>No teams.</p>}</div>
        {department.status === "ACTIVE" ? <div className="hr-governed-controls">
          <h3>Edit department</h3>
          <OrganizationRecordForm action={updateDepartmentWithStateAction} className="hr-form-grid" submitLabel="Save department" resetOnSuccess={false} fields={[
            ...managementFields(department.id, "Edit reason"),
            { name: "name", label: "Name", defaultValue: department.name, required: true, maxLength: 120 },
            { name: "description", label: "Description", defaultValue: department.description ?? "", type: "textarea", maxLength: 500 },
            { name: "headEmployeeId", label: "Department head", defaultValue: department.headEmployeeId ?? "", options: employees.map(employee => ({ value: employee.id, label: `${employee.legalFirstName} ${employee.lastName}` })) },
          ]} />
          <OrganizationRecordForm action={archiveDepartmentWithStateAction} fields={managementFields(department.id, "Archive reason")} className="hr-inline-action" submitLabel="Archive department" />
        </div> : <p className="hr-history-note">Archived history is retained.</p>}
      </>} /></td></tr>)}</tbody></table></div>{!departments.length && <p className="hr-empty">No departments yet.</p>}</section>
  </main>;
}
