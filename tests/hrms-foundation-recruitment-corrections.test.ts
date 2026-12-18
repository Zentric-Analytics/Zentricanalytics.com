import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const schema = read("prisma/schema.prisma");
const migration = read("prisma/migrations/20261214120000_hr_organizational_foundation_and_stage8_reopen/migration.sql");
const vacancy = read("src/lib/hr/recruitment/vacancies.ts");
const offers = read("src/lib/hr/recruitment/offers.ts");
const actions = read("src/app/admin/applications/actions.ts");

describe("Mission 1 organizational foundation and recruitment corrections", () => {
  it("adds only lightweight reusable, organization-scoped department and position models", () => {
    expect(schema).toMatch(/model HrDepartment \{[\s\S]*?@@unique\(\[organizationId, normalizedName\]\)/);
    expect(schema).toMatch(/model HrJobPosition \{[\s\S]*?@@unique\(\[departmentId, normalizedName\]\)/);
    expect(schema).toContain("@@unique([id, organizationId, departmentId])");
    expect(migration).toContain('"HrEmployee_placement_pair_check"');
    expect(migration).toContain('"HrVacancy_jobPositionId_organizationId_departmentId_fkey"');
    expect(migration).toContain('"HrRecruitmentOfferVersion_jobPositionId_organizationId_departmentId_fkey"');
    expect(migration).toContain('UPDATE "HrRecruitmentOfferVersion" AS version');
  });

  it("requires a valid active department-position pair and never seeds departments", () => {
    expect(vacancy).toContain("Choose both an active department and a job position");
    expect(vacancy).toContain('active: true, department: { active: true }');
    const directory = read("src/app/hr/admin/organization/page.tsx");
    expect(directory).toContain("directory intentionally starts empty");
    expect(directory).toContain("no illustrative departments or positions have been preloaded");
  });

  it("restricts organizational changes to the designated primary administrator at the transaction boundary", () => {
    const organizationActions = read("src/app/hr/admin/organization/actions.ts");
    expect(organizationActions).toContain("auth.user.isPrimaryAdmin");
    expect(organizationActions).toContain("recheckPrimary(tx");
    expect(organizationActions).toContain('"recruitment.admin"');
  });

  it("inherits contractual placement from the vacancy and snapshots names on offer versions", () => {
    expect(offers).toContain("vacancy.jobPosition.name");
    expect(offers).toContain("departmentNameSnapshot: vacancy.department?.name");
    expect(offers).toContain("jobPositionNameSnapshot: vacancy.jobPosition?.name");
    expect(offers).toContain("organizationId: input.organizationId");
    expect(read("src/app/track/portal/page.tsx")).toContain("departmentNameSnapshot");
  });

  it("keeps agreement release bound to the persisted draft and its accepted offer", () => {
    const release = actions.slice(actions.indexOf("export async function adminStage5AgreementAction"), actions.indexOf("export async function adminStage5Action"));
    expect(actions).toContain("export async function saveStage5DraftFormAction");
    expect(release).toContain("current.draftVersion !== expectedDraftVersion");
    expect(release).toContain("current.draftDigest !== expectedDraftDigest");
    expect(release).toContain("current.draftAcceptedOfferVersionId !== terms.id");
    expect(release).toContain("content = { title: current.title, agreementText: current.agreementText");
    expect(read("src/app/admin/applications/[id]/RecruitmentDetail.tsx")).toContain("Release to Candidate");
  });

  it("requires a separate accessible rejection confirmation and primary-admin reopening confirmation", () => {
    const rejectDialog = read("src/app/admin/applications/[id]/Stage8RejectConfirmation.tsx");
    const reopenDialog = read("src/app/admin/applications/[id]/Stage8ReopenConfirmation.tsx");
    const detail = read("src/app/admin/applications/[id]/RecruitmentDetail.tsx");
    expect(rejectDialog).toContain('type="button" onClick={() => setOpen(true)}>Reject at Final Review');
    expect(rejectDialog).toContain('role="alertdialog"');
    expect(rejectDialog).toContain('type="submit" name="action" value="reject"');
    expect(rejectDialog).toContain("Confirm Rejection");
    expect(rejectDialog).not.toContain("<form");
    expect(detail.indexOf('name="finalHrNotes"')).toBeLessThan(detail.indexOf("<Stage8RejectConfirmation />"));
    expect(detail.indexOf('name="candidateFacingNote"')).toBeLessThan(detail.indexOf("<Stage8RejectConfirmation />"));
    expect(rejectDialog).toContain("trapFocus");
    expect(reopenDialog).toContain('role="alertdialog"');
    expect(reopenDialog).toContain('name="reason"');
    expect(reopenDialog).toContain("Confirm Reopening");
    const reopen = actions.slice(actions.indexOf("export async function adminStage8ReopenAction"));
    expect(reopen).toContain("requirePrimaryFinalHiringAuthority(tx, scope)");
    expect(reopen).toContain("status: 'Rejected'");
    expect(reopen).toContain("source: 'STAGE8_REOPEN'");
    expect(reopen).not.toContain("hrEmployee.create");
    expect(reopen).not.toContain("hrPreHireConversion.create");
  });

  it("exposes the new organization directory in primary-admin navigation", () => {
    expect(read("src/components/HrAdminShell.tsx")).toContain('{ label: "Organization", href: "/hr/admin/organization", icon: Landmark }');
    expect(read("src/components/HrAdminFrame.tsx")).toContain("primaryAdminLinks");
  });

  it("queues the environment-scoped reopening notice and fences stale delivery by application version", () => {
    expect(read("src/lib/hr/notifications/recruitment-email-scope.mjs")).toContain('"hr-application-reopened"');
    const worker = read("src/lib/hr/notifications/worker.ts");
    expect(worker).toContain('"hr-application-reopened"');
    expect(worker).toContain("APPLICATION_BASE_URL");
    const dispatcher = read("src/lib/hr/notifications/dispatch-engine.ts");
    expect(dispatcher).toContain("applicationVersion");
    expect(dispatcher).toContain("current.template==='hr-application-reopened'");
  });
});
