import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const schema = read("prisma/schema.prisma");
const migration = read("prisma/migrations/20260730080000_hrms_blueprint_completion/migration.sql");
const outbox = read("src/lib/hr/notifications/outbox.ts");
const reports = read("src/app/api/hr/reports/[report]/route.ts");

describe("HRMS blueprint completion audit", () => {
  it("persists in-app notifications and per-category preferences", () => {
    expect(schema).toContain("model HrNotification {");
    expect(schema).toContain("model HrNotificationPreference {");
    expect(schema).toContain("@@unique([userId, category])");
    expect(migration).toContain('CREATE TABLE "HrNotification"');
    expect(migration).toContain('CREATE TABLE "HrNotificationPreference"');
  });

  it("creates in-app notifications in the same transaction as durable email jobs", () => {
    expect(outbox).toContain("client.hrEmailOutbox.upsert");
    expect(outbox).toContain("client.hrNotification.upsert");
    expect(outbox).toContain("preference?.emailEnabled === false");
    expect(outbox).toContain("preference?.inAppEnabled !== false");
  });

  it("implements the employee profile and notification destinations", () => {
    const profile = read("src/app/hr/employee/profile/page.tsx");
    const notifications = read("src/app/hr/notifications/page.tsx");
    expect(profile).toContain("Your complete employment record");
    expect(profile).toContain("Agreed start");
    expect(notifications).toContain("Notification preferences");
    expect(notifications).toContain("Mark all read");
  });

  it("provides retained operational exports", () => {
    for (const report of ["employees", "recruitment", "audit"]) {
      expect(reports).toContain(`report === "${report}"`);
    }
    expect(reports).toContain("csvCell");
    expect(reports).toContain("hr.report.exported");
  });

  it("links navigation only to implemented self-service destinations", () => {
    const employeeLayout = read("src/app/hr/employee/layout.tsx");
    expect(employeeLayout).toMatch(/\["My Profile",\s*"\/hr\/employee\/profile"\]/);
    expect(employeeLayout).toMatch(/\["Notifications",\s*"\/hr\/employee\/notifications"\]/);
    expect(employeeLayout).toMatch(/\["Security",\s*"\/hr\/security"\]/);
    expect(employeeLayout).toContain('links={preparing ? preparationLinks : links}');
  });

  it("uses the organization-year employee number sequence for recruitment conversion", () => {
    const recruitment = read("src/app/admin/applications/actions.ts");
    expect(recruitment).toContain("hrEmployeeNumberSequence.upsert");
    expect(recruitment).toContain("generatedEmployeeNumber");
    expect(recruitment).not.toContain("employeeNumber: app.applicationId");
  });
});
