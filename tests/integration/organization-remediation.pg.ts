import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const browser = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({ cookies: async () => ({
  get: (name: string) => browser.cookies.has(name) ? { value: browser.cookies.get(name) } : undefined,
  set: (name: string, value: string) => browser.cookies.set(name, value),
}) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: () => { throw new Error("TEST_REDIRECT"); }, forbidden: () => { throw new Error("TEST_FORBIDDEN"); } }));

import { prisma } from "../../src/lib/prisma";
import { createHrSession } from "../../src/lib/hr/auth/session";
import { sealHrCredential } from "../../src/lib/hr/auth/crypto";
import { createDepartmentWithStateAction } from "../../src/app/hr/admin/departments/actions";
import {
  approveOrganizationChangeWithStateAction, commitOrganizationImportWithStateAction, createOrganizationRecordWithStateAction,
  requestOrganizationChangeWithStateAction, validateOrganizationImportWithStateAction,
} from "../../src/app/hr/admin/organization/actions";
import { createPositionWithStateAction } from "../../src/app/hr/admin/positions/actions";

const idle = { status: "idle" } as const;

function form(fields: Record<string, string | File>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

async function fixture(grants = true) {
  const id = randomUUID();
  const organization = await prisma.hrOrganization.create({ data: { slug: "synthetic-org-" + id, name: "Synthetic organization" } });
  const organizationId = organization.id;
  const role = await prisma.hrRole.create({ data: { organizationId, key: "HR_ADMIN", name: "Synthetic HR administrator" } });
  for (const key of grants ? ["organization.structure.manage", "organization.structure.import", "organization.position.approve", "department.manage", "position.manage"] : []) {
    const permission = await prisma.hrPermission.create({ data: { organizationId, key } });
    await prisma.hrRolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
  }
  const user = await prisma.hrUser.create({ data: { organizationId, email: id + "@example.test", status: "ACTIVE", mfaEnabled: true, mfaSecretEncrypted: sealHrCredential("JBSWY3DPEHPK3PXP", "local-test-fixture-secret-encryption-key") } });
  await prisma.hrUserRole.create({ data: { userId: user.id, roleId: role.id } });
  await createHrSession(user.id);
  return organizationId;
}

beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL!);
  if (process.env.APP_ENV !== "test" || url.hostname !== "127.0.0.1" || url.pathname !== "/org_remediation_integration") {
    throw new Error("Requires the dedicated loopback org_remediation_integration database.");
  }
  const [row] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  if (row.name !== "org_remediation_integration") throw new Error("Unexpected PostgreSQL database.");
});
beforeEach(() => { browser.cookies.clear(); });
afterAll(() => prisma.$disconnect());

describe("organization record actions with PostgreSQL", () => {
  const legalFields = { kind: "legal-entity", code: "SYN-LEGAL", name: "Synthetic legal entity", countryCode: "NG", currency: "NGN", timezone: "Africa/Lagos" };
  const today = new Date().toISOString().slice(0, 10);

  it("requires a real permission and rejects future and cross-tenant parents", async () => {
    await expect(createOrganizationRecordWithStateAction(idle, form(legalFields))).rejects.toThrow("TEST_REDIRECT");
    await fixture(false);
    await expect(createOrganizationRecordWithStateAction(idle, form(legalFields))).rejects.toThrow("TEST_FORBIDDEN");
    const foreign = await fixture();
    await createOrganizationRecordWithStateAction(idle, form(legalFields));
    const foreignParent = await prisma.hrLegalEntity.findFirstOrThrow({ where: { organizationId: foreign } });
    const own = await fixture();
    expect((await createOrganizationRecordWithStateAction(idle, form({ ...legalFields, effectiveFrom: "2099-01-01" }))).status).toBe("success");
    const future = await prisma.hrLegalEntity.findFirstOrThrow({ where: { organizationId: own } });
    const unit = { kind: "business-unit", code: "UNIT", name: "Synthetic unit", effectiveFrom: today };
    for (const parent of [future, foreignParent]) {
      expect(await createOrganizationRecordWithStateAction(idle, form({ ...unit, legalEntityId: parent.id }))).toMatchObject({
        status: "error", errors: { legalEntityId: expect.stringContaining("active legal entity") },
      });
    }
    expect(await prisma.hrBusinessUnit.count({ where: { organizationId: own } })).toBe(0);
    expect(await prisma.hrAuditEvent.count({ where: { organizationId: own, action: "hr.organization.structure.created" } })).toBe(1);
  });

  it("returns a duplicate department-name error and commits only one audited record", async () => {
    const organizationId = await fixture();
    expect((await createDepartmentWithStateAction(idle, form({ code: "FIRST", name: "Same name" }))).status).toBe("success");
    expect(await createDepartmentWithStateAction(idle, form({ code: "SECOND", name: "Same name" }))).toMatchObject({
      status: "error", errors: { name: expect.stringContaining("unique") },
    });
    expect(await prisma.hrDepartment.count({ where: { organizationId } })).toBe(1);
    expect(await prisma.hrAuditEvent.count({ where: { organizationId, action: "hr.department.created" } })).toBe(1);
  });

  it("rejects a late CSV uniqueness conflict, updates row errors, and writes no partial records", async () => {
    const organizationId = await fixture();
    const file = new File(["code,name\nSYN-GOOD,Would be first\nSYN-LATE,Would conflict"], "org-test.csv", { type: "text/csv" });
    expect((await validateOrganizationImportWithStateAction(idle, form({ kind: "job-family", file }))).status).toBe("success");
    const batch = await prisma.hrOrganizationImportBatch.findFirstOrThrow({ where: { organizationId } });
    expect(batch.invalidCount).toBe(0);
    await createOrganizationRecordWithStateAction(idle, form({ kind: "job-family", code: "SYN-LATE", name: "Concurrent save" }));
    expect((await commitOrganizationImportWithStateAction(idle, form({ batchId: batch.id }))).status).toBe("error");
    const current = await prisma.hrOrganizationImportBatch.findUniqueOrThrow({ where: { id: batch.id }, include: { rows: true } });
    expect(current).toMatchObject({ invalidCount: 1, validCount: 1, committedAt: null });
    expect(current.rows.some(row => !row.valid && JSON.stringify(row.errors).includes("already in use"))).toBe(true);
    expect(await prisma.hrJobFamily.findMany({ where: { organizationId }, select: { code: true } })).toEqual([{ code: "SYN-LATE" }]);
    expect(await prisma.hrAuditEvent.count({ where: { organizationId, action: "hr.organization.import.committed" } })).toBe(0);
  });

  it("rolls back all committed rows if the import audit write fails", async () => {
    const organizationId = await fixture();
    const file = new File(["code,name\nSYN-FIRST,First\nSYN-SECOND,Second"], "org-rollback.csv", { type: "text/csv" });
    expect((await validateOrganizationImportWithStateAction(idle, form({ kind: "job-family", file }))).status).toBe("success");
    const batch = await prisma.hrOrganizationImportBatch.findFirstOrThrow({ where: { organizationId } });
    const name = "org_audit_" + randomUUID().replaceAll("-", "");
    await prisma.$executeRawUnsafe(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW."organizationId" = '${organizationId}' AND NEW.action = 'hr.organization.import.committed'
      THEN RAISE EXCEPTION 'Synthetic audit write failure'; END IF; RETURN NEW; END; $$`);
    try {
      await prisma.$executeRawUnsafe(`CREATE TRIGGER ${name} BEFORE INSERT ON "HrAuditEvent" FOR EACH ROW EXECUTE FUNCTION ${name}()`);
      await expect(commitOrganizationImportWithStateAction(idle, form({ batchId: batch.id }))).rejects.toThrow("Synthetic audit write failure");
      expect(await prisma.hrJobFamily.count({ where: { organizationId } })).toBe(0);
      expect(await prisma.hrOrganizationImportRow.count({ where: { batchId: batch.id, committedId: { not: null } } })).toBe(0);
      expect(await prisma.hrOrganizationImportBatch.findUniqueOrThrow({ where: { id: batch.id } })).toMatchObject({ status: "VALIDATED", committedAt: null });
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${name} ON "HrAuditEvent"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION ${name}()`);
    }
  });

  it("denies self-approval for organization restructuring", async () => {
    const organizationId = await fixture();
    await createDepartmentWithStateAction(idle, form({ code: "DEPT", name: "Test department" }));
    const department = await prisma.hrDepartment.findFirstOrThrow({ where: { organizationId } });
    const result = await requestOrganizationChangeWithStateAction(idle, form({ entityType: "DEPARTMENT", entityId: department.id, effectiveAt: "2099-01-01", name: "New name", reason: "Test independent approval" }));
    expect(result.status).toBe("success");
    const change = await prisma.hrOrganizationChange.findFirstOrThrow({ where: { organizationId } });
    expect(await approveOrganizationChangeWithStateAction(idle, form({ changeId: change.id, reason: "Test same actor" }))).toMatchObject({
      status: "error", message: expect.stringContaining("cannot approve their own change"),
    });
    expect((await prisma.hrOrganizationChange.findUniqueOrThrow({ where: { id: change.id } })).status).toBe("PENDING_APPROVAL");
  });

  it("rejects a position with an inconsistent legal entity and unit without writing a draft", async () => {
    const organizationId = await fixture();
    const create = (fields: Record<string, string>) => createOrganizationRecordWithStateAction(idle, form(fields));
    await create({ ...legalFields, effectiveFrom: today });
    await create({ ...legalFields, code: "OTHER-LEGAL", effectiveFrom: today });
    const legal = await prisma.hrLegalEntity.findFirstOrThrow({ where: { organizationId, code: "SYN-LEGAL" } });
    const other = await prisma.hrLegalEntity.findFirstOrThrow({ where: { organizationId, code: "OTHER-LEGAL" } });
    await create({ kind: "business-unit", code: "UNIT", name: "Test unit", legalEntityId: legal.id, effectiveFrom: today });
    const unit = await prisma.hrBusinessUnit.findFirstOrThrow({ where: { organizationId } });
    const result = await createPositionWithStateAction(idle, form({
      code: "POS", title: "Test position", currency: "NGN", departmentId: legal.id,
      legalEntityId: other.id, businessUnitId: unit.id, divisionId: unit.id,
      locationId: legal.id, costCenterId: legal.id, gradeId: legal.id, jobProfileId: legal.id,
    }));
    expect(result).toMatchObject({ status: "error", errors: { businessUnitId: expect.stringContaining("chosen legal entity") } });
    expect(await prisma.hrPosition.count({ where: { organizationId } })).toBe(0);
  });
});
