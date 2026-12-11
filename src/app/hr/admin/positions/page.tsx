import { BriefcaseBusiness, CircleCheck, Clock3, DoorOpen } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/hr/permissions/authorize";
import {
  createPositionWithStateAction,
  updatePositionWithStateAction,
  archivePositionWithStateAction,
  openPositionAction,
  submitPositionAction,
  reconcilePositionAction,
} from "./actions";
import { PositionDecisionForm } from "./PositionDecisionForm";
import { PositionReviewModal } from "./PositionReviewModal";
import { OrganizationRecordForm, type OrganizationField } from "@/components/OrganizationRecordForm";
import { organizationOption, prerequisite } from "@/lib/hr/organization/form-options";
import { isPrimaryAdministrator } from "@/lib/hr/permissions/primary-admin";
import { activeOn } from "@/lib/hr/organization/record-input";
import type { HrPosition } from "@prisma/client";
export default async function PositionsPage() {
  const auth = await requirePermission("position.manage"),
    organizationId = auth.user.organizationId;
  const now = new Date();
  const dated = { organizationId, ...activeOn(now) };
  const active = { organizationId, status: "ACTIVE" as const };
  const [positions, departments, teams, jobProfiles, legalEntities, units, divisions, locations, costCenters, grades] = await Promise.all([
    prisma.hrPosition.findMany({
      where: { organizationId },
      include: {
        department: true,
        team: true,
        _count: { select: { employeeAssignments: true } },
      },
      orderBy: [{ lifecycleStatus: "asc" }, { title: "asc" }],
    }),
    prisma.hrDepartment.findMany({
      where: { organizationId, status: "ACTIVE" },
      orderBy: { name: "asc" },
    }),
    prisma.hrTeam.findMany({
      where: { ...active, department: active },
      include: { department: true },
      orderBy: { name: "asc" },
    }),
    prisma.hrJobProfile.findMany({
      where: { ...active, jobFamily: active },
      orderBy: { title: "asc" },
    }),
    prisma.hrLegalEntity.findMany({ where: dated, orderBy: { name: "asc" } }),
    prisma.hrBusinessUnit.findMany({ where: { ...dated, legalEntity: dated }, orderBy: { name: "asc" } }),
    prisma.hrDivision.findMany({ where: { ...dated, businessUnit: { ...dated, legalEntity: dated } }, orderBy: { name: "asc" } }),
    prisma.hrLocation.findMany({ where: { ...dated, legalEntity: dated }, orderBy: { name: "asc" } }),
    prisma.hrCostCenter.findMany({ where: { ...dated, legalEntity: dated }, orderBy: { name: "asc" } }),
    prisma.hrGrade.findMany({ where: active, orderBy: { level: "asc" } }),
  ]);
  function positionFields(position?: HrPosition): OrganizationField[] {
    return [
      { name: "code", label: "Code", required: true, maxLength: 32, defaultValue: position?.code },
      { name: "title", label: "Title", required: true, maxLength: 120, defaultValue: position?.title },
      { name: "departmentId", label: "Department", required: true, defaultValue: position?.departmentId, options: departments.map(item => organizationOption(item)), prerequisite: prerequisite("departments#create-department", "Manage departments") },
      { name: "teamId", label: "Team", defaultValue: position?.teamId ?? "", dependsOn: "departmentId", options: teams.map(item => organizationOption({ ...item, name: `${item.department.name} — ${item.name}` }, item.departmentId)) },
      { name: "currency", label: "Currency", defaultValue: position?.currency ?? "NGN", required: true, maxLength: 3 },
      { name: "salaryBandMinimum", label: "Band minimum", type: "number", min: "0", step: "0.01", defaultValue: position?.salaryBandMinimum?.toString() },
      { name: "salaryBandMaximum", label: "Band maximum", type: "number", min: "0", step: "0.01", defaultValue: position?.salaryBandMaximum?.toString() },
      { name: "description", label: "Description", type: "textarea", maxLength: 500, defaultValue: position?.description ?? "" },
    ];
  }
  const placementFields: OrganizationField[] = [
    { name: "legalEntityId", label: "Legal entity", required: true, options: legalEntities.map(item => organizationOption(item)), prerequisite: prerequisite("legal-entities", "Manage legal entities") },
    { name: "businessUnitId", label: "Business unit", required: true, dependsOn: "legalEntityId", options: units.map(item => organizationOption(item, item.legalEntityId)), prerequisite: prerequisite("business-units", "Manage business units") },
    { name: "divisionId", label: "Division", required: true, dependsOn: "businessUnitId", options: divisions.map(item => organizationOption(item, item.businessUnitId)), prerequisite: prerequisite("divisions", "Manage divisions") },
    { name: "locationId", label: "Location", required: true, dependsOn: "legalEntityId", options: locations.map(item => organizationOption(item, item.legalEntityId)), prerequisite: prerequisite("locations", "Manage locations") },
    { name: "costCenterId", label: "Cost center", required: true, dependsOn: "legalEntityId", options: costCenters.map(item => organizationOption(item, item.legalEntityId)), prerequisite: prerequisite("cost-centers", "Manage cost centers") },
    { name: "jobProfileId", label: "Job profile", required: true, options: jobProfiles.map(item => organizationOption({ ...item, name: item.title })), prerequisite: prerequisite("jobs", "Manage jobs") },
    { name: "gradeId", label: "Grade", required: true, options: grades.map(item => organizationOption(item)), prerequisite: prerequisite("grades", "Manage grades") },
  ];
  const count = (s: string) =>
      positions.filter((p) => p.lifecycleStatus === s).length,
    stats = [
      {
        label: "Total positions",
        value: positions.length,
        icon: BriefcaseBusiness,
      },
      { label: "Open", value: count("OPEN"), icon: DoorOpen },
      { label: "Approved", value: count("APPROVED"), icon: CircleCheck },
      {
        label: "Pending approval",
        value: count("PENDING_APPROVAL"),
        icon: Clock3,
      },
    ];
  return (
    <main>
      <div className="hr-page-heading">
        <div>
          <h1 className="hr-page-title">Positions</h1>
          <p className="hr-page-subtitle">
            Approval-controlled organizational seats with governed capacity.
          </p>
        </div>
        <a className="btn btn-primary" href="#create-position">
          Create draft position
        </a>
      </div>
      <div className="hr-grid-4">
        {stats.map(({ label, value, icon: Icon }) => (
          <article className="hr-card hr-stat" key={label}>
            <span className="hr-icon">
              <Icon />
            </span>
            <div>
              <strong>{value}</strong>
              <p>{label}</p>
            </div>
          </article>
        ))}
      </div>
      <section
        className="hr-card hr-form-panel hr-wide-form"
        id="create-position"
      >
        <div className="hr-panel-heading">
          <span className="hr-icon">
            <BriefcaseBusiness />
          </span>
          <div>
            <h2>Create draft position</h2>
            <p>Define a governed seat before submitting it for approval.</p>
          </div>
        </div>
        <OrganizationRecordForm className="hr-position-form" action={createPositionWithStateAction}
          fields={[...positionFields(), ...placementFields]} submitLabel="Create draft" />

      </section>
      <section className="hr-card hr-register">
        <div className="hr-register-heading">
          <div>
            <h2>Positions register</h2>
            <p>
              Capacity, assignment history, lifecycle state, and approval
              actions.
            </p>
          </div>
          <span>{positions.length} records</span>
        </div>
        <div className="hr-table-wrap">
          <table>
            <thead>
              <tr>
                <th>Code</th>
                <th>Title</th>
                <th>Department</th>
                <th>Team</th>
                <th>Band</th>
                <th>Capacity</th>
                <th>Assignments</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {positions.map((p) => {
                const band =
                  p.salaryBandMinimum || p.salaryBandMaximum
                    ? `${p.currency} ${p.salaryBandMinimum?.toString() ?? "—"} – ${p.salaryBandMaximum?.toString() ?? "—"}`
                    : "Not set";
                const managementFields: OrganizationField[] = [
                  { name: "id", type: "hidden", label: "", defaultValue: p.id },
                  { name: "reason", label: "Reason", required: true, maxLength: 500 },
                ];
                const controls = p.status === "ARCHIVED" ? <p>This position is archived.</p> : (
                  <div className="hr-governed-controls">
                    <h3>Position lifecycle actions</h3>
                    {p.lifecycleStatus === "DRAFT" && <OrganizationRecordForm action={updatePositionWithStateAction}
                      fields={[...positionFields(p), ...managementFields]} className="hr-position-form"
                      submitLabel="Save draft" resetOnSuccess={false} />}
                    {["DRAFT", "REJECTED", "CLOSED", "CANCELLED"].includes(p.lifecycleStatus) && <OrganizationRecordForm
                      action={archivePositionWithStateAction} fields={managementFields} className="hr-inline-action" submitLabel="Archive position" />}
                    {p.lifecycleStatus === "DRAFT" && auth.permissions.has("organization.position.create") && (
                      <DecisionForm
                        action={submitPositionAction}
                        id={p.id}
                        label="Submit for approval"
                      />
                    )}
                    {p.lifecycleStatus === "PENDING_APPROVAL" && auth.permissions.has("organization.position.approve") &&
                      (p.requestedById !== auth.user.id || isPrimaryAdministrator({ ...auth.user, roles: auth.roles }) ? <>
                        <PositionDecisionForm decision="approve" id={p.id} />
                        <PositionDecisionForm decision="reject" id={p.id} />
                      </> : <p>A different authorized administrator must decide this request.</p>)}
                    {p.lifecycleStatus === "APPROVED" && auth.permissions.has("organization.position.manage_state") && (
                      <DecisionForm
                        action={openPositionAction}
                        id={p.id}
                        label="Open position"
                      />
                    )}
                    {p.status === "ACTIVE" && p.approvedAt && ["OPEN", "PARTIALLY_FILLED", "FILLED"].includes(p.lifecycleStatus) && (
                      <form action={reconcilePositionAction} className="hr-inline-action">
                        <input type="hidden" name="id" value={p.id} />
                        <input type="hidden" name="expectedVersion" value={p.version} />
                        <input className="input" name="reason" placeholder="Reconcile capacity reason" required minLength={3} maxLength={500} />
                        <button className="btn btn-primary">Reconcile capacity</button>
                      </form>
                    )}
                    {!["DRAFT", "PENDING_APPROVAL", "APPROVED", "OPEN", "PARTIALLY_FILLED", "FILLED"].includes(
                      p.lifecycleStatus,
                    ) && (
                      <p className="hr-history-note">
                        No lifecycle action is currently available.
                      </p>
                    )}
                  </div>
                );
                return (
                  <tr key={p.id}>
                    <td>
                      <code>{p.code}</code>
                    </td>
                    <td>
                      <strong>{p.title}</strong>
                    </td>
                    <td>{p.department.name}</td>
                    <td>{p.team?.name ?? "—"}</td>
                    <td>{band}</td>
                    <td>
                      {p.headcountLimit} / {p.fullTimeEquivalent.toString()} FTE
                    </td>
                    <td>{p._count.employeeAssignments}</td>
                    <td>
                      <span className="hr-status success">
                        {p.status === "ARCHIVED" ? "ARCHIVED" : p.lifecycleStatus.replaceAll("_", " ")}
                      </span>
                    </td>
                    <td>
                      <PositionReviewModal
                        position={{
                          title: p.title,
                          code: p.code,
                          description: p.description,
                          status: p.status === "ARCHIVED" ? "ARCHIVED" : p.lifecycleStatus,
                          department: p.department.name,
                          team: p.team?.name ?? "—",
                          band,
                          headcount: p._count.employeeAssignments,
                          approved: p.headcountLimit,
                          createdAt: p.createdAt.toISOString(),
                          updatedAt: p.updatedAt.toISOString(),
                        }}
                        controls={controls}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!positions.length && <p className="hr-empty">No positions yet.</p>}
      </section>
    </main>
  );
}
function DecisionForm({
  action,
  id,
  label,
}: {
  action: (formData: FormData) => Promise<void>;
  id: string;
  label: string;
}) {
  return (
    <form action={action} className="hr-inline-action">
      <input type="hidden" name="id" value={id} />
      <input
        className="input"
        name="reason"
        placeholder={`${label} reason`}
        required
      />
      <button className="btn btn-primary">{label}</button>
    </form>
  );
}
