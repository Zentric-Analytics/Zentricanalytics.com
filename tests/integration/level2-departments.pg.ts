import crypto from 'node:crypto';
import path from 'node:path';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (key: string) => state.cookies.has(key) ? { value: state.cookies.get(key)! } : undefined, set: (key: string, value: string) => state.cookies.set(key, value) }) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: () => { throw new Error('TEST_REDIRECT'); }, forbidden: () => { throw new Error('TEST_FORBIDDEN'); } }));
import { prisma } from '../../src/lib/prisma';
import { createHrSession } from '../../src/lib/hr/auth/session';
import { sealHrCredential } from '../../src/lib/hr/auth/crypto';
import { createDepartmentWithStateAction } from '../../src/app/hr/admin/departments/actions';

beforeEach(async () => {
  state.cookies.clear();
  const u = new URL(process.env.DATABASE_URL!);
  expect([process.env.APP_ENV, u.hostname, u.port, u.pathname]).toEqual(['test', '127.0.0.1', '55439', '/za_mission_20261130']);
  const [r] = await prisma.$queryRawUnsafe<Array<{ directory: string }>>("SELECT current_setting('data_directory') AS directory");
  expect(path.resolve(r.directory)).toBe(path.resolve('../level2/ZA-LEVEL2-PRODUCTION-ACCEPTANCE-AND-RELEASE-READINESS/pg-data'));
});
afterAll(async () => { await prisma.$disconnect(); });
const form = (code = 'ENG', name = 'Synthetic Engineering', extra: Record<string, string> = {}) => {
  const f = new FormData(); for (const [k,v] of Object.entries({ code, name, description: 'Synthetic acceptance fixture', ...extra })) f.set(k,v); return f;
};
async function fixture(allow = true) {
  const org = await prisma.hrOrganization.create({ data: { slug: `l2-dept-${crypto.randomUUID()}`, name: 'Synthetic department tenant' } });
  const role = await prisma.hrRole.create({ data: { organizationId: org.id, key: allow ? 'HR_ADMIN' : 'EMPLOYEE', name: 'Synthetic fixture role' } });
  if (allow) {
    const permission = await prisma.hrPermission.create({ data: { organizationId: org.id, key: 'department.manage' } });
    await prisma.hrRolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
  }
  const user = await prisma.hrUser.create({ data: { organizationId: org.id, email: `dept-${crypto.randomUUID()}@example.test`, status: 'ACTIVE', mfaEnabled: true, mfaSecretEncrypted: sealHrCredential('JBSWY3DPEHPK3PXP') } });
  await prisma.hrUserRole.create({ data: { userId: user.id, roleId: role.id } });
  await createHrSession(user.id); return { org, user };
}
it('creates normalized tenant-bound department and atomic audit, ignoring forged tenant fields', async () => {
  const foreign = await fixture(); const own = await fixture();
  const result = await createDepartmentWithStateAction({ status: 'idle' }, form(' eng ', '  Synthetic Engineering  ', { organizationId: foreign.org.id }));
  expect(result.status).toBe('success');
  const row = await prisma.hrDepartment.findUniqueOrThrow({ where: { organizationId_code: { organizationId: own.org.id, code: 'ENG' } } });
  expect(row.name).toBe('Synthetic Engineering'); expect(row.status).toBe('ACTIVE');
  expect(await prisma.hrDepartment.count({ where: { organizationId: foreign.org.id } })).toBe(0);
  const events = await prisma.hrAuditEvent.findMany({ where: { entityId: row.id } });
  expect(events).toHaveLength(1); expect(events[0].actorUserId).toBe(own.user.id); expect(events[0].action).toBe('hr.department.created');
});
it('returns field feedback for invalid code/name/description without writes', async () => {
  const f = await fixture();
  const result = await createDepartmentWithStateAction({ status: 'idle' }, form('Human Resources', 'A', { description: 'x'.repeat(501) }));
  expect(result.status).toBe('error'); expect(Object.keys(result.errors!)).toEqual(expect.arrayContaining(['code','name','description']));
  expect(await prisma.hrDepartment.count({ where: { organizationId: f.org.id } })).toBe(0);
  expect(await prisma.hrAuditEvent.count({ where: { organizationId: f.org.id } })).toBe(0);
});
it('reports same-tenant duplicate and concurrent duplicate once, while permitting same code in another tenant', async () => {
  const f = await fixture();
  const results = await Promise.all([createDepartmentWithStateAction({ status: 'idle' }, form()), createDepartmentWithStateAction({ status: 'idle' }, form())]);
  expect(results.map(r => r.status).sort()).toEqual(['error','success']);
  expect(results.find(r => r.status === 'error')?.errors?.code).toBeTruthy();
  expect(await prisma.hrDepartment.count({ where: { organizationId: f.org.id } })).toBe(1);
  expect(await prisma.hrAuditEvent.count({ where: { organizationId: f.org.id, action: 'hr.department.created' } })).toBe(1);
  const other = await fixture(); expect((await createDepartmentWithStateAction({ status: 'idle' }, form())).status).toBe('success');
  expect(await prisma.hrDepartment.count({ where: { organizationId: other.org.id } })).toBe(1);
});
it('retains authentication, role and MFA denials instead of converting them to field errors', async () => {
  await expect(createDepartmentWithStateAction({ status: 'idle' }, form())).rejects.toThrow('TEST_REDIRECT');
  const f = await fixture(false); await expect(createDepartmentWithStateAction({ status: 'idle' }, form())).rejects.toThrow('TEST_FORBIDDEN');
  const privileged = await fixture();
  await prisma.hrUser.update({ where: { id: privileged.user.id }, data: { mfaEnabled: false } });
  await expect(createDepartmentWithStateAction({ status: 'idle' }, form())).rejects.toThrow('TEST_REDIRECT');
  expect(await prisma.hrDepartment.count({ where: { organizationId: { in: [f.org.id, privileged.org.id] } } })).toBe(0);
});
it('rolls back department creation if audit persistence fails and does not report success', async () => {
  const f = await fixture(), suffix = crypto.randomBytes(5).toString('hex'), fn = `l2_dept_audit_${suffix}`, trigger = `l2_dept_trigger_${suffix}`;
  await prisma.$executeRawUnsafe(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."organizationId" = '${f.org.id}' AND NEW.action = 'hr.department.created' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER ${trigger} BEFORE INSERT ON "HrAuditEvent" FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
  try {
    await expect(createDepartmentWithStateAction({ status: 'idle' }, form())).rejects.toThrow();
    expect(await prisma.hrDepartment.count({ where: { organizationId: f.org.id } })).toBe(0);
  } finally { await prisma.$executeRawUnsafe(`DROP TRIGGER ${trigger} ON "HrAuditEvent"`); await prisma.$executeRawUnsafe(`DROP FUNCTION ${fn}()`); }
});
