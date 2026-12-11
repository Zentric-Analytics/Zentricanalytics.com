import { describe, expect, it } from "vitest";
import { offerPositionIssues, offerWorksiteIssue } from "../src/lib/hr/recruitment/offer-placement";

const now = new Date("2026-07-01T12:00:00Z");
const future = new Date("2026-07-02T00:00:00Z");
const active = { status: "ACTIVE", effectiveFrom: now, effectiveTo: null };
const vacancy = { departmentId: "design", legalEntityId: "legal-entity", locationId: "worksite" };
const worksite = { ...active, legalEntityId: vacancy.legalEntityId };
const position = {
  ...active, departmentId: vacancy.departmentId, legalEntityId: vacancy.legalEntityId,
  lifecycleStatus: "OPEN", department: { organizationId: "tenant", status: "ACTIVE" },
};
const eligible = { now, vacancy, worksite, position, organizationId: "tenant", legalEntity: active };

describe("offer position eligibility", () => {
  it("allows open or partially filled positions when placement and effective dates match", () => {
    expect(offerPositionIssues(eligible)).toEqual([]);
    expect(offerPositionIssues({ ...eligible, position: { ...position, lifecycleStatus: "PARTIALLY_FILLED" } })).toEqual([]);
    expect(offerPositionIssues({ ...eligible, vacancy: { ...vacancy, legalEntityId: null } })).toEqual([]);
  });

  it("explains lifecycle, record status and both effective-date boundaries", () => {
    const problems = (changes: Partial<Parameters<typeof offerPositionIssues>[0]["position"]>) =>
      offerPositionIssues({ ...eligible, position: { ...position, ...changes } }).map(issue => issue.message);
    expect(problems({ lifecycleStatus: "APPROVED" })).toEqual([expect.stringContaining("current lifecycle: approved")]);
    expect(problems({ status: "INACTIVE" })).toEqual([expect.stringContaining("inactive")]);
    expect(problems({ effectiveFrom: future })).toEqual([expect.stringContaining("not yet effective")]);
    expect(problems({ effectiveTo: now })).toEqual([expect.stringContaining("no longer effective")]);
  });

  it("explains an open position's incompatible department and legal entity independently", () => {
    const issues = offerPositionIssues({ ...eligible, position: { ...position, departmentId: "other", legalEntityId: "other" } });
    expect(issues).toEqual([
      { field: "departmentId", message: expect.stringContaining("match the vacancy's department") },
      { field: "legalEntityId", message: expect.stringContaining("match the vacancy's legal entity") },
      { field: "legalEntityId", message: expect.stringContaining("match the approved worksite's legal entity") },
    ]);
  });

  it("rejects inactive or out-of-tenant organizational records", () => {
    expect(offerPositionIssues({ ...eligible, legalEntity: { ...active, effectiveFrom: future } })[0]?.message).toContain("legal entity is not yet effective");
    expect(offerPositionIssues({ ...eligible, legalEntity: null })[0]?.message).toContain("legal entity could not be found in this organization");
    expect(offerPositionIssues({ ...eligible, position: { ...position, department: { ...position.department, status: "INACTIVE" } } })[0]?.message).toContain("department is inactive");
    expect(offerPositionIssues({ ...eligible, position: { ...position, department: { ...position.department, organizationId: "other" } } })[0]?.message).toContain("department could not be found in this organization");
  });

  it("identifies missing, inactive, expired or mismatched vacancy worksites", () => {
    expect(offerWorksiteIssue(vacancy, worksite, now)).toBeNull();
    expect(offerWorksiteIssue(null, null, now)?.message).toContain("Link the application");
    expect(offerWorksiteIssue({ ...vacancy, locationId: null }, null, now)?.message).toContain("Assign an approved worksite");
    expect(offerWorksiteIssue(vacancy, null, now)?.message).toContain("could not be found");
    expect(offerWorksiteIssue(vacancy, { ...worksite, status: "INACTIVE" }, now)?.message).toContain("worksite is inactive");
    expect(offerWorksiteIssue(vacancy, { ...worksite, effectiveTo: now }, now)?.message).toContain("worksite is no longer effective");
    expect(offerWorksiteIssue(vacancy, { ...worksite, legalEntityId: "other" }, now)?.message).toContain("legal entity does not match");
  });
});
