import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(path, "utf8");

describe("governed position job-profile mapping", () => {
  it("requires an active tenant-scoped job profile when a position is created", () => {
    const page = read("src/app/hr/admin/positions/page.tsx");
    const actions = read("src/app/hr/admin/positions/actions.ts");

    const placement = read("src/lib/hr/organization/position-placement.ts");
    expect(page).toContain('name: "jobProfileId"');
    expect(page).toContain('label: "Job profile", required: true');
    expect(actions).toContain("positionCreateInput");
    expect(placement).toContain('const active = { organizationId, status: "ACTIVE" as const }');
    expect(placement).toContain("id: placement.jobProfileId, jobFamily: active");
    expect(actions).not.toContain('code: "DEFAULT"');
  });
});
