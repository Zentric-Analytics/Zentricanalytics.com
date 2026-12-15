import { randomUUID } from 'node:crypto';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, expect, it } from 'vitest';
import VacancyPage, { generateMetadata } from '@/app/careers/[slug]/page';
import { careersVacancyQuery } from '@/app/careers/public-vacancy';
import { prisma } from '@/lib/prisma';

beforeAll(async () => {
  const target = new URL(process.env.DATABASE_URL ?? 'postgresql://missing/missing');
  expect([process.env.APP_ENV, target.hostname, target.port, target.pathname])
    .toEqual(['test', '127.0.0.1', '55439', '/zentric_final_release_acceptance_20261214']);
  const [identity] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  expect(identity.name).toBe(target.pathname.slice(1));
});
afterAll(() => prisma.$disconnect());

it('applies the public Careers policy to direct detail and metadata requests, including after closure', async () => {
  const run = randomUUID();
  const org = await prisma.hrOrganization.upsert({
    where: { slug: 'zentric-analytics' }, update: {}, create: { slug: 'zentric-analytics', name: 'Synthetic employer' },
  });
  const other = await prisma.hrOrganization.create({ data: { slug: run, name: 'Other synthetic employer' } });
  const owner = (organizationId: string) => prisma.hrUser.create({
    data: { organizationId, email: `owner-${organizationId}-${run}@example.test`, status: 'ACTIVE' },
  });
  const reviewer = await owner(org.id);
  const outsider = await owner(other.id);
  const role = await prisma.hrRole.upsert({
    where: { organizationId_key: { organizationId: org.id, key: 'ADMIN' } }, update: {},
    create: { organizationId: org.id, key: 'ADMIN', name: 'Synthetic administrator' },
  });
  const permission = await prisma.hrPermission.upsert({
    where: { organizationId_key: { organizationId: org.id, key: 'application.review' } }, update: {},
    create: { organizationId: org.id, key: 'application.review' },
  });
  await prisma.hrRolePermission.createMany({ data: [{ roleId: role.id, permissionId: permission.id }], skipDuplicates: true });
  await prisma.hrUserRole.create({ data: { userId: reviewer.id, roleId: role.id } });

  const vacancy = async (user: typeof reviewer) => {
    const ref = randomUUID();
    return prisma.hrVacancy.create({ data: {
      vacancyNumber: `vac-${ref}`, publicSlug: `role-${ref}`, organizationId: user.organizationId, title: 'Synthetic vacancy',
      vacancyOwnerId: user.id, createdById: user.id, updatedById: user.id, responsibleHrUserId: user.id,
      description: 'Support synthetic data projects', employmentType: 'FULL_TIME', workMode: 'REMOTE',
      responsibilities: ['Build pipelines'], minimumQualifications: [], preferredQualifications: [], numberOfOpenings: 1,
      requiredDocuments: ['CV'], screeningQuestions: ['private-question'], salaryMinimum: 27000, salaryMaximum: 35000,
      status: 'OPEN', careersVisible: true, publishedAt: new Date(),
    } });
  };
  const own = await vacancy(reviewer);
  const foreign = await vacancy(outsider);
  const props = (slug: string) => ({ params: Promise.resolve({ slug }) });
  const listing = async () => (await prisma.hrVacancy.findMany({
    ...careersVacancyQuery, where: { ...careersVacancyQuery.where, id: { in: [own.id, foreign.id] } },
  })).map(row => row.publicSlug);
  const inaccessible = async (slug: string) => {
    await expect(VacancyPage(props(slug))).rejects.toMatchObject({ digest: 'NEXT_HTTP_ERROR_FALLBACK;404' });
    await expect(generateMetadata(props(slug))).rejects.toMatchObject({ digest: 'NEXT_HTTP_ERROR_FALLBACK;404' });
  };
  await inaccessible(foreign.publicSlug);
  await inaccessible(own.id);
  expect(await listing()).toEqual([own.publicSlug]);
  const open = renderToStaticMarkup(await VacancyPage(props(own.publicSlug)));
  expect(open).toContain(`href="/apply?vacancy=${own.publicSlug}"`);
  expect(open).toContain('Build pipelines');
  expect(open).not.toMatch(/private-question|@example.test|27,?000|35,?000/);

  for (const status of ['CLOSED', 'FILLED'] as const) {
    await prisma.hrVacancy.update({ where: { id: own.id }, data: { status, careersVisible: false, publicSalary: true } });
    expect(await listing()).toEqual([own.publicSlug]);
    const closed = renderToStaticMarkup(await VacancyPage(props(own.publicSlug)));
    expect(closed).toContain('NGN 27,000–35,000');
    expect(closed).toContain('disabled=""');
    expect(closed).not.toContain('/apply?vacancy=');
  }
  for (const data of [
    { status: 'OPEN', careersVisible: false },
    { status: 'PAUSED' }, { status: 'CANCELLED' }, { status: 'DRAFT' }, { status: 'APPROVED' }, { status: 'SCHEDULED' },
    { status: 'OPEN', careersVisible: true, publishedAt: null }, { status: 'CLOSED', publishedAt: null },
  ] as const) {
    await prisma.hrVacancy.update({ where: { id: own.id }, data });
    expect(await listing()).toEqual([]);
    await inaccessible(own.publicSlug);
  }
});
