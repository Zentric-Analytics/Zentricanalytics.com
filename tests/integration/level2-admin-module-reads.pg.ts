import crypto from 'node:crypto';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (k: string) => state.cookies.has(k) ? { value: state.cookies.get(k)! } : undefined, set: (k: string, v: string) => state.cookies.set(k, v) }) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: () => { throw new Error('TEST_REDIRECT'); }, forbidden: () => { throw new Error('TEST_FORBIDDEN'); } }));
import { prisma } from '../../src/lib/prisma';
import { createHrSession } from '../../src/lib/hr/auth/session';
import { sealHrCredential } from '../../src/lib/hr/auth/crypto';
import { HR_PERMISSIONS } from '../../src/lib/hr/permissions/catalog';
import Dashboard from '../../src/app/hr/admin/dashboard/page';
import Organization from '../../src/app/hr/admin/organization/page';
import Departments from '../../src/app/hr/admin/departments/page';
import Positions from '../../src/app/hr/admin/positions/page';
import Users from '../../src/app/hr/admin/users/page';
import Assignments from '../../src/app/hr/admin/assignments/page';
import Leave from '../../src/app/hr/admin/leave/page';
import Time from '../../src/app/hr/admin/time/page';
import Employees from '../../src/app/hr/admin/employees/page';
import Lifecycle from '../../src/app/hr/admin/employment-lifecycle/page';
import HiringTeams from '../../src/app/hr/admin/hiring-teams/page';
import Vacancies from '../../src/app/hr/admin/vacancies/page';
import Recruitment from '../../src/app/hr/admin/recruitment/page';
import Stages from '../../src/app/hr/recruitment/page';
import Documents from '../../src/app/hr/admin/documents/page';
import Assets from '../../src/app/hr/admin/assets/page';
import Workflows from '../../src/app/hr/admin/workflows/page';
import Reports from '../../src/app/hr/admin/reports/page';
import Audits from '../../src/app/hr/admin/audit/page';
import Settings from '../../src/app/hr/admin/settings/page';
import Security from '../../src/app/hr/security/page';
const modules = [
  ['Dashboard', () => Dashboard(), true], ['Organization', () => Organization(), true],
  ['Departments', () => Departments(), true], ['Positions', () => Positions(), true],
  ['Users', () => Users({ searchParams: Promise.resolve({}) }), true], ['Assignments', () => Assignments(), true],
  ['Leave', () => Leave(), true], ['Time and attendance', () => Time(), true],
  ['Employees', () => Employees({ searchParams: Promise.resolve({}) }), true], ['Employment lifecycle', () => Lifecycle(), true],
  ['Hiring teams', () => HiringTeams(), true], ['Vacancies', () => Vacancies(), true],
  ['Recruitment', () => Recruitment(), true], ['Recruitment stages', () => Stages(), false],
  ['Documents', () => Documents(), true], ['Assets', () => Assets(), true], ['Workflows', () => Workflows(), true],
  ['Reports', () => Reports(), true], ['Audits', () => Audits({ searchParams: Promise.resolve({}) }), true],
  ['Settings', () => Settings(), true], ['Security', () => Security({ searchParams: Promise.resolve({}) }), false],
] as const;
let adminId: string, employeeId: string;
function project(element: unknown) {
  const seen = new WeakSet<object>();
  return JSON.stringify(element, (key, value) => {
    if (['type', '_owner', '_store'].includes(key)) return undefined;
    if (value && typeof value === 'object') { if (seen.has(value)) return undefined; seen.add(value); }
    return value;
  });
}
async function guard() {
  const u = new URL(process.env.DATABASE_URL!); expect([process.env.APP_ENV, u.hostname, u.port, u.pathname]).toEqual(['test', '127.0.0.1', '55439', '/za_mission_20261130']);
  const [r] = await prisma.$queryRawUnsafe<Array<{ directory: string }>>("SELECT current_setting('data_directory') AS directory");
  expect(path.resolve(r.directory)).toBe(path.resolve('../level2/ZA-LEVEL2-PRODUCTION-ACCEPTANCE-AND-RELEASE-READINESS/pg-data'));
}
beforeAll(async () => {
  await guard();
  for (const foreign of [true, false]) {
    const marker = foreign ? 'FOREIGN-MODULE-SENTINEL' : 'OWN-MODULE-SENTINEL', org = await prisma.hrOrganization.create({ data: { slug: `l2-module-${crypto.randomUUID()}`, name: marker } });
    const admin = await prisma.hrUser.create({ data: { organizationId: org.id, email: `${marker}-${crypto.randomUUID()}@example.test`, status: 'ACTIVE', mfaEnabled: true, mfaSecretEncrypted: sealHrCredential('JBSWY3DPEHPK3PXP') } });
    const role = await prisma.hrRole.create({ data: { organizationId: org.id, key: 'HR_ADMIN', name: marker } });
    await prisma.hrUserRole.create({ data: { userId: admin.id, roleId: role.id } });
    for (const key of HR_PERMISSIONS) { const permission = await prisma.hrPermission.create({ data: { organizationId: org.id, key } }); await prisma.hrRolePermission.create({ data: { roleId: role.id, permissionId: permission.id } }); }
    const department = await prisma.hrDepartment.create({ data: { organizationId: org.id, code: 'MODULE', name: marker } });
    await prisma.hrPosition.create({ data: { organizationId: org.id, departmentId: department.id, code: 'MODULE', title: marker } });
    await prisma.hrEmployee.create({ data: { organizationId: org.id, userId: admin.id, employeeNumber: 'MODULE', legalFirstName: marker, lastName: marker, employmentStatus: 'ACTIVE' } });
    await prisma.hrAsset.create({ data: { organizationId: org.id, assetTag: 'MODULE', type: 'Laptop', name: marker, currency: 'NGN', condition: 'NEW', createdById: admin.id } });
    await prisma.hrHiringTeam.create({ data: { organizationId: org.id, name: marker, createdById: admin.id } });
    await prisma.hrAuditEvent.create({ data: { organizationId: org.id, actorUserId: admin.id, entityType: marker, action: 'synthetic.module.fixture', correlationId: crypto.randomUUID() } });
    if (!foreign) {
      adminId = admin.id;
      const employee = await prisma.hrUser.create({ data: { organizationId: org.id, email: `module-employee-${crypto.randomUUID()}@example.test`, status: 'ACTIVE' } });
      const employeeRole = await prisma.hrRole.create({ data: { organizationId: org.id, key: 'EMPLOYEE', name: 'Synthetic unprivileged employee' } });
      await prisma.hrUserRole.create({ data: { userId: employee.id, roleId: employeeRole.id } }); employeeId = employee.id;
    }
  }
}, 60000);
afterAll(async () => prisma.$disconnect());
it.each(modules)('%s queries the real fixture, excludes seeded foreign entities, and enforces authentication/role access', async (_name, page, restricted) => {
  await guard(); state.cookies.clear();
  await expect(page()).rejects.toThrow('TEST_REDIRECT');
  await createHrSession(adminId);
  const element = await page();
  // Server result and client-bound props only. Actual browser rendering is
  // separate evidence; this does not pretend to execute client components.
  const projection = project(element); expect(projection).toBeTruthy(); expect(projection).not.toContain('FOREIGN-MODULE-SENTINEL');
  await createHrSession(employeeId);
  if (restricted) await expect(page()).rejects.toThrow('TEST_FORBIDDEN');
  else expect(project(await page())).not.toContain('FOREIGN-MODULE-SENTINEL');
});
