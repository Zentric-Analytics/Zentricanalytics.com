import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { openingHeadcount, percentage, reportPeriod, safeReportFileName, turnoverRate } from "../src/lib/hr/reports/metrics";
import { permissionsForRole } from "../src/lib/hr/permissions/catalog";
import { GET } from "../src/app/api/hr/reports/[report]/route";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), groupBy: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/hr/auth/session", () => ({ getAuthenticatedHrUser: mocks.auth }));
vi.mock("@/lib/prisma", () => ({ prisma: { jobApplication: { groupBy: mocks.groupBy } } }));
vi.mock("@/lib/hr/audit", () => ({ appendHrAudit: mocks.audit }));

const root = process.cwd();
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

describe("HRMS reports and analytics", () => {
  it("calculates headcount and turnover with a stable average denominator", () => {
    expect(openingHeadcount({ closingHeadcount: 110, hires: 20, terminations: 10 })).toBe(100);
    expect(turnoverRate({ openingHeadcount: 100, closingHeadcount: 110, terminations: 10 })).toBe(9.52);
    expect(turnoverRate({ openingHeadcount: 0, closingHeadcount: 0, terminations: 0 })).toBe(0);
    expect(percentage(25, 200)).toBe(12.5);
  });
  it("uses UTC bounded annual report periods and safe filenames", () => {
    expect(reportPeriod(2026).startsAt.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(reportPeriod(2026).endsAt.toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(() => reportPeriod(1999)).toThrow("invalid");
    expect(safeReportFileName("../../Payroll = export", new Date("2026-08-01T00:00:00Z"))).toBe("hr-payroll-export-2026-08-01.csv");
  });
  it("keeps reporting out of employee self-service roles", () => {
    expect(permissionsForRole("ADMIN")).toEqual(expect.arrayContaining(["report.read", "report.export"]));
    expect(permissionsForRole("HR_ADMIN")).toEqual(expect.arrayContaining(["report.read", "report.export"]));
    expect(permissionsForRole("PAYROLL_ADMIN")).toEqual(expect.arrayContaining(["report.read", "report.export"]));
    expect(permissionsForRole("EMPLOYEE")).not.toContain("report.read");
  });
  it("enforces export and module permissions with tenant predicates", () => {
    const route = read("src/app/api/hr/reports/[report]/route.ts");
    expect(route).toContain('auth.permissions.has("report.export")');
    expect(route).toContain("auth.permissions.has(modulePermission)");
    expect(route).toContain("organizationId = auth.user.organizationId");
    expect(route).toContain('"Cache-Control": "private, no-store"');
    expect(route).toContain("appendHrAudit");
  });
  it("neutralizes CSV formulas and avoids floating-point payroll totals", () => {
    const route = read("src/app/api/hr/reports/[report]/route.ts");
    expect(route).toContain("csvCell");
    expect(route).toContain("new Prisma.Decimal(0)");
    expect(route).not.toContain("Number(item.netPay)");
  });
  it("enforces the database tenant link and scopes pipeline export to the authenticated tenant", async () => {
    const migration = read("prisma/migrations/20260730060000_hrms_reports_analytics/migration.sql");
    expect(migration).toContain('ALTER TABLE "JobApplication" ADD COLUMN "organizationId"');
    expect(migration).toContain("JobApplication_organizationId_fkey");

    const perms = new Set(["report.export"]);
    mocks.auth.mockResolvedValue({ user: { organizationId: "verified-tenant", id: "reporter", mfaEnabled: true }, roles: ["HR_ADMIN"], permissions: perms });
    mocks.groupBy.mockResolvedValue([{ status: "Pending Review", _count: { _all: 2 } }]);
    const request = new Request("http://127.0.0.1:3186/api/hr/reports/recruitment?organizationId=unrelated-tenant");
    const context = { params: Promise.resolve({ report: "recruitment" }) };
    expect((await GET(request, context)).status).toBe(403);
    expect(mocks.groupBy).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();

    perms.add("employee.read_all");
    const result = await GET(request, context);
    expect(result.status).toBe(200);
    expect(result.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await result.text()).toContain('"Pending Review","2"');
    expect(mocks.groupBy).toHaveBeenCalledExactlyOnceWith({
      by: ["status"], where: { organizationId: "verified-tenant", deletedAt: null, createdAt: { gte: expect.any(Date), lt: expect.any(Date) } },
      _count: { _all: true },
    });
    expect(mocks.audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ organizationId: "verified-tenant", actorUserId: "reporter", action: "hr.report.exported" }));
  });
  it("provides every blueprint report family", () => {
    const route = read("src/app/api/hr/reports/[report]/route.ts");
    for (const report of ["employees", "headcount", "turnover", "recruitment", "leave", "payroll", "assets", "audit"]) expect(route).toContain(`${report}:`);
  });
});
