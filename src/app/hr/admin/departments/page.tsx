import { Building2, CircleCheck, Network, Users } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/hr/permissions/authorize";
import { archiveDepartmentAction, archiveTeamAction, createTeamAction, updateDepartmentAction } from "./actions";
import { CreateDepartmentForm } from "./CreateDepartmentForm";
import { DepartmentManageModal } from "./DepartmentManageModal";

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
      <article className="hr-card hr-form-panel"><div className="hr-panel-heading"><span className="hr-icon"><Network /></span><div><h2>Create team</h2><p>Add a team within an active department.</p></div></div><form action={createTeamAction} className="hr-form-grid"><label className="hr-field-span">Department<select className="input" name="departmentId" required><option value="">Select department</option>{active.map(department => <option value={department.id} key={department.id}>{department.name}</option>)}</select></label><label>Team code<input className="input" name="code" required /></label><label>Team name<input className="input" name="name" required /></label><button className="btn btn-primary hr-field-action">Create team</button></form></article>
    </section>
    <section className="hr-card hr-register"><div className="hr-register-heading"><div><h2>Department register</h2><p>Review structure, staffing history, teams, and governed actions.</p></div><span>{departments.length} records</span></div><div className="hr-table-wrap"><table><thead><tr><th>Department</th><th>Code</th><th>Head</th><th>Positions</th><th>Assignments</th><th>Teams</th><th>Status</th><th>Actions</th></tr></thead><tbody>{departments.map(department => <tr key={department.id}><td><strong>{department.name}</strong><small>{department.description || "No description"}</small></td><td><code>{department.code}</code></td><td>{department.headEmployee ? `${department.headEmployee.legalFirstName} ${department.headEmployee.lastName}` : "Not assigned"}</td><td>{department._count.positions}</td><td>{department._count.employeeAssignments}</td><td>{department._count.teams}</td><td><span className={`hr-status ${department.status === "ACTIVE" ? "success" : "neutral"}`}>{department.status}</span></td><td><DepartmentManageModal department={{ id: department.id, name: department.name, code: department.code, description: department.description, status: department.status, head: department.headEmployee ? `${department.headEmployee.legalFirstName} ${department.headEmployee.lastName}` : "Not assigned", employees: department._count.employeeAssignments, teams: department._count.teams, positions: department._count.positions, createdAt: department.createdAt.toISOString() }} controls={<><div className="hr-team-list"><strong>Teams</strong>{department.teams.length ? department.teams.map(team => <div key={team.id}><span>{team.name} <small>({team.status})</small></span>{team.status === "ACTIVE" && <form action={archiveTeamAction}><input type="hidden" name="id" value={team.id} /><input className="input" name="reason" placeholder="Archive reason" required /><button className="btn btn-danger">Archive team</button></form>}</div>) : <p>No teams.</p>}</div>{department.status === "ACTIVE" ? <div className="hr-governed-controls"><h3>Edit department</h3><form action={updateDepartmentAction}><input type="hidden" name="id" value={department.id} /><label>Name<input className="input" name="name" defaultValue={department.name} required /></label><label>Description<textarea className="input" name="description" defaultValue={department.description ?? ""} /></label><label>Department head<select className="input" name="headEmployeeId" defaultValue={department.headEmployeeId ?? ""}><option value="">No department head</option>{employees.map(employee => <option value={employee.id} key={employee.id}>{employee.legalFirstName} {employee.lastName}</option>)}</select></label><label>Reason<input className="input" name="reason" required /></label><button className="btn btn-primary">Save department</button></form><form action={archiveDepartmentAction}><input type="hidden" name="id" value={department.id} /><input className="input" name="reason" placeholder="Archive reason" required /><button className="btn btn-danger">Archive department</button></form></div> : <p className="hr-history-note">Archived history is retained.</p>}</>} /></td></tr>)}</tbody></table></div>{!departments.length && <p className="hr-empty">No departments yet.</p>}</section>
  </main>;
}
