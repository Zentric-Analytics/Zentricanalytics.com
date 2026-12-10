import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/hr/permissions/authorize";
import { changeHierarchyParentWithStateAction, createOrganizationRecordWithStateAction, renameOrganizationRecordWithStateAction } from "@/app/hr/admin/organization/actions";
import { hierarchyKind, structureLabels, type StructureKind } from "@/lib/hr/organization/record-input";
import { OrganizationRecordForm, type OrganizationField } from "./OrganizationRecordForm";
import { organizationOption, prerequisite } from "@/lib/hr/organization/form-options";

const labels: Record<StructureKind, string> = {
  "legal-entity": "Legal entities", "business-unit": "Business units", division: "Divisions",
  location: "Locations", "cost-center": "Cost centers", "job-family": "Job families", job: "Jobs", grade: "Grades",
};

type DimensionRow = {
  id: string;
  code: string;
  name: string;
  status: string;
  effectiveFrom?: Date;
  effectiveTo?: Date | null;
  scopeId?: string;
  parentId?: string | null;
};

export async function OrganizationDimensionPage({ kind }: { kind: StructureKind }) {
  const auth = await requirePermission("organization.structure.manage");
  const where = { organizationId: auth.user.organizationId };
  const active = { ...where, status: "ACTIVE" as const };
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const [legalEntities, businessUnits, jobFamilies] = await Promise.all([
    prisma.hrLegalEntity.findMany({ where: active, orderBy: { name: "asc" } }),
    prisma.hrBusinessUnit.findMany({ where: { ...active, legalEntity: active }, include: { legalEntity: true }, orderBy: { name: "asc" } }),
    prisma.hrJobFamily.findMany({ where: active, orderBy: { name: "asc" } }),
  ]);
  const records: DimensionRow[] =
    kind === "legal-entity" ? await prisma.hrLegalEntity.findMany({ where, orderBy: { name: "asc" } })
    : kind === "business-unit" ? (await prisma.hrBusinessUnit.findMany({ where, orderBy: { name: "asc" } })).map(row => ({ ...row, scopeId: row.legalEntityId, parentId: row.parentBusinessUnitId }))
    : kind === "division" ? (await prisma.hrDivision.findMany({ where, orderBy: { name: "asc" } })).map(row => ({ ...row, scopeId: row.businessUnitId, parentId: row.parentDivisionId }))
    : kind === "location" ? (await prisma.hrLocation.findMany({ where, orderBy: { name: "asc" } })).map(row => ({ ...row, scopeId: row.legalEntityId, parentId: row.parentLocationId }))
    : kind === "cost-center" ? (await prisma.hrCostCenter.findMany({ where, orderBy: { name: "asc" } })).map(row => ({ ...row, scopeId: row.legalEntityId, parentId: row.parentCostCenterId }))
    : kind === "job-family" ? await prisma.hrJobFamily.findMany({ where, orderBy: { name: "asc" } })
    : kind === "job" ? (await prisma.hrJobProfile.findMany({ where, orderBy: { title: "asc" } })).map(row => ({ ...row, name: row.title }))
    : await prisma.hrGrade.findMany({ where, orderBy: { level: "asc" } });

  const label = structureLabels[kind];
  const canHaveParent = hierarchyKind.safeParse(kind).success;
  const activeRecords = records.filter(record => record.status === "ACTIVE");
  const fields: OrganizationField[] = [
    { name: "kind", type: "hidden", label: "", defaultValue: kind },
    { name: "code", label: "Code", required: true, maxLength: 32 },
    { name: "name", label: kind === "job" ? "Title" : "Name", required: true, maxLength: 160 },
  ];
  if (!["job", "job-family", "grade"].includes(kind)) {
    fields.push({ name: "effectiveFrom", label: "Effective from", type: "date", required: true, defaultValue: today });
  }
  if (["business-unit", "location", "cost-center"].includes(kind)) {
    fields.push({ name: "legalEntityId", label: "Legal entity", required: true, options: legalEntities.map(item => organizationOption(item)), prerequisite: prerequisite("legal-entities", "Manage legal entities") });
  }
  if (kind === "division") {
    fields.push({ name: "businessUnitId", label: "Business unit", required: true, options: businessUnits.map(({ legalEntity, ...item }) => organizationOption({
      ...item, effectiveFrom: item.effectiveFrom > legalEntity.effectiveFrom ? item.effectiveFrom : legalEntity.effectiveFrom,
      effectiveTo: item.effectiveTo && legalEntity.effectiveTo ? new Date(Math.min(+item.effectiveTo, +legalEntity.effectiveTo)) : item.effectiveTo ?? legalEntity.effectiveTo,
    })), prerequisite: prerequisite("business-units", "Manage business units") });
  }
  if (canHaveParent) fields.push({ name: "parentId", label: "Parent " + label.toLowerCase(), options: activeRecords.map(item => organizationOption(item, item.scopeId)), dependsOn: kind === "division" ? "businessUnitId" : "legalEntityId" });
  if (kind === "job") fields.push({ name: "jobFamilyId", label: "Job family", required: true, options: jobFamilies.map(item => organizationOption(item)), prerequisite: prerequisite("job-families", "Manage job families") });
  if (kind === "legal-entity" || kind === "location") fields.push(
    { name: "countryCode", label: "Country code", required: true, defaultValue: "NG", maxLength: 2 },
    { name: "timezone", label: "Timezone", required: true, defaultValue: "Africa/Lagos", maxLength: 80 },
  );
  if (["legal-entity", "cost-center", "grade"].includes(kind)) fields.push({ name: "currency", label: "Currency", required: true, defaultValue: "NGN", maxLength: 3 });
  if (kind === "location") fields.push({ name: "locationType", label: "Location type", required: true, defaultValue: "HEAD_OFFICE", options: ["HEAD_OFFICE", "REGIONAL_OFFICE", "BRANCH", "CLIENT_SITE", "REMOTE", "VIRTUAL"].map(value => ({ value, label: value.replaceAll("_", " ") })) });
  if (kind === "grade") fields.push(
    { name: "level", label: "Level", type: "number", min: "1", required: true },
    { name: "minimumSalary", label: "Minimum salary", type: "number", min: "0", step: "0.01" },
    { name: "midpointSalary", label: "Midpoint salary", type: "number", min: "0", step: "0.01" },
    { name: "maximumSalary", label: "Maximum salary", type: "number", min: "0", step: "0.01" },
  );
  return <>
    <a className="text-sm font-semibold text-teal-700" href="/hr/admin/organization">← Organization workspace</a>
    <h1 className="mt-3 text-3xl font-bold">{labels[kind]}</h1>
    <section className="mt-6 rounded-2xl bg-white p-5">
      <h2 className="font-bold">Create {label.toLowerCase()}</h2>
      <OrganizationRecordForm className="mt-4 grid gap-3 md:grid-cols-3" fields={fields} action={createOrganizationRecordWithStateAction} submitLabel="Create" />
    </section>
    <section className="mt-6 overflow-x-auto rounded-2xl bg-white p-5">
      <table className="w-full text-left text-sm"><thead><tr className="border-b"><th className="py-3">Code</th><th>Name</th><th>Status</th><th>Effective</th>{canHaveParent && <th>Parent</th>}<th>Actions</th></tr></thead>
      <tbody>{records.map(record => {
        const isCurrent = record.status === "ACTIVE" && (!record.effectiveFrom || record.effectiveFrom <= now) && (!record.effectiveTo || now < record.effectiveTo);
        const identity: OrganizationField[] = [
          { name: "kind", label: "", type: "hidden", defaultValue: kind },
          { name: "id", label: "", type: "hidden", defaultValue: record.id },
        ];
        const reason: OrganizationField = { name: "reason", label: "Reason", required: true, maxLength: 500 };
        return <tr className="border-b last:border-0" key={record.id}><td className="py-3 font-mono">{record.code}</td><td>{record.name}</td><td>{record.status}</td>
          <td>{record.effectiveFrom?.toLocaleDateString() ?? "Current"}</td>
          {canHaveParent && <td>{records.find(parent => parent.id === record.parentId)?.name ?? "—"}</td>}
          <td>{isCurrent && <details className="py-2"><summary>Manage {record.code}</summary>
            <OrganizationRecordForm className="mt-3 grid gap-2" fields={[...identity, { name: "name", label: kind === "job" ? "Title" : "Name", required: true, maxLength: 160, defaultValue: record.name }, reason]}
              action={renameOrganizationRecordWithStateAction} submitLabel="Save name" resetOnSuccess={false} />
            {canHaveParent && <OrganizationRecordForm className="mt-3 grid gap-2" asOf={now.toISOString()} fields={[...identity,
              { name: "parentId", label: "Parent " + label.toLowerCase(), defaultValue: record.parentId ?? "", options: activeRecords.filter(item => item.id !== record.id && item.scopeId === record.scopeId).map(item => organizationOption(item)) }, reason]}
              action={changeHierarchyParentWithStateAction} submitLabel="Save parent" resetOnSuccess={false} />}
          </details>}</td>
        </tr>;
      })}</tbody></table>
      {!records.length && <p className="py-5 text-slate-500">No records yet.</p>}
    </section>
  </>;
}
