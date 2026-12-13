import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

describe("HRMS page-level redesign", () => {
  it("keeps report exports permission-gated and employee data live", () => {
    const reports = read("src/app/hr/admin/reports/page.tsx");
    const employees = read("src/app/hr/admin/employees/page.tsx");
    expect(reports).toContain('auth.permissions.has("report.export")');
    expect(reports).toContain('auth.permissions.has("payroll.read_bank_details")');
    expect(reports).toContain('auth.permissions.has("audit.read")');
    expect(employees).toContain("prisma.hrEmployee.findMany");
    expect(employees).toContain("employmentAssignments");
    expect(employees).toContain("/hr/admin/employees/new");
  });
});
