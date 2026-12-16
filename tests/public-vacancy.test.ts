import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import Careers from '@/app/careers/page';
import VacancyPage, { generateMetadata } from '@/app/careers/[slug]/page';
import { publicVacancyFilter } from '@/lib/hr/recruitment/vacancy-intake';

const db = vi.hoisted(() => ({
  hrVacancy: { findMany: vi.fn(), findFirst: vi.fn() }, hrUser: { findFirst: vi.fn() }, jobApplication: { count: vi.fn() },
}));
vi.mock('@/lib/prisma', () => ({ prisma: db }));
vi.mock("next/navigation", () => ({ usePathname: () => "/careers" }));

const vacancy = {
  id: 'internal-id', organizationId: 'internal-org', responsibleHrUserId: 'private-owner', hiringTeamId: null,
  status: 'OPEN', careersVisible: true, publishedAt: new Date('2020-01-01'), applicationLimit: null,
  vacancyNumber: 'VAC-2032-000001', publicSlug: 'data engineering & analytics', title: 'Data Engineer',
  description: 'Build <script> safely.\nMaintain pipelines.', responsibilities: ['Test changes', 'Review code'],
  minimumQualifications: ['SQL'], preferredQualifications: ['Cloud certification'],
  requiredDocuments: ['CV', 'Transcript', '', { internal: 'private-data' }], screeningQuestions: ['private-question'],
  employmentType: 'FULL_TIME', workMode: 'HYBRID', locationLabel: 'Lagos',
  numberOfOpenings: 3, filledOpenings: 1, applicationDeadline: new Date('2099-04-03T11:30:00Z'),
  publicSalary: false, salaryMinimum: '12345', salaryMaximum: '45678', currency: 'NGN',
};
const props = { params: Promise.resolve({ slug: vacancy.publicSlug }) };
const slug = encodeURIComponent(vacancy.publicSlug);
const render = async () => renderToStaticMarkup(await VacancyPage(props));

beforeEach(() => {
  vi.resetAllMocks();
  db.hrVacancy.findFirst.mockResolvedValue(vacancy);
  db.hrUser.findFirst.mockImplementation(async ({ where }: { where: { id?: string; isPrimaryAdmin?: boolean } }) =>
    where.isPrimaryAdmin ? null : { id: 'private-owner', email: 'private-reviewer@example.test' });
});

it('links every advertised role to its own page and only offers applications for eligible roles', async () => {
  db.hrVacancy.findMany.mockResolvedValue([vacancy, { ...vacancy, id: 'two', publicSlug: 'two', status: 'CLOSED', careersVisible: false }]);
  const html = renderToStaticMarkup(await Careers());
  expect(html.match(/View Vacancy/g)).toHaveLength(2);
  expect(html).toContain(`href="/careers/${slug}"`);
  expect(html).toContain('href="/careers/two"');
  expect(html).toContain(`href="/apply?vacancy=${slug}"`);
  expect(html).not.toContain('/apply?vacancy=two');
  expect(html).not.toMatch(/12345|45678|private-/);
});

it('renders public structured details safely and sends the same vacancy to Stage 1', async () => {
  const html = await render();
  expect(db.hrVacancy.findFirst.mock.calls[0][0].where).toEqual({
    ...publicVacancyFilter, organization: { slug: 'zentric-analytics' }, publicSlug: vacancy.publicSlug,
  });
  expect(db.hrVacancy.findFirst.mock.calls[0][0].select).not.toHaveProperty('screeningQuestions');
  for (const text of [
    vacancy.vacancyNumber, vacancy.title, 'Build &lt;script&gt; safely.\nMaintain pipelines.', 'Test changes', 'Review code',
    'SQL', 'Cloud certification', 'Full-time', 'Hybrid', 'Lagos', 'Available openings</dt><dd>2</dd>',
    '3 Apr 2099, 11:30 UTC', 'CV', 'Transcript', 'Applications open',
    `href="/apply?vacancy=${slug}"`, 'href="/careers#open-roles-heading"',
  ]) expect(html).toContain(text);
  expect(html).not.toMatch(/12345|45678|private-|internal-|<script>/);
  expect(await generateMetadata(props)).toMatchObject({ title: vacancy.title, alternates: { canonical: `/careers/${slug}` } });
});

it.each([
  [{ status: 'CLOSED', careersVisible: false }, 'Applications closed'],
  [{ status: 'FILLED', careersVisible: false }, 'Filled'],
  [{ filledOpenings: 3 }, 'Filled'],
  [{ applicationLimit: 1 }, 'Applications closed'],
  [{ applicationDeadline: new Date('2000-04-03') }, 'Applications closed'],
  [{ responsibleHrUserId: null }, 'Applications unavailable'],
])('keeps details readable but blocks applying when %o', async (changes, label) => {
  db.hrVacancy.findFirst.mockResolvedValue({ ...vacancy, ...changes });
  db.jobApplication.count.mockResolvedValue(1);
  const html = await render();
  expect(html).toContain(vacancy.title);
  expect(html).toContain(label);
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Apply for this role<\/button>/);
  expect(html).not.toMatch(/\/apply\?vacancy|Available openings/);
});

it('omits absent optional fields and malformed lists while displaying a public salary', async () => {
  db.hrVacancy.findFirst.mockResolvedValue({
    ...vacancy, publicSalary: true, preferredQualifications: [], applicationDeadline: null,
    locationLabel: null, requiredDocuments: { private: 'private-data' },
  });
  const html = await render();
  expect(html).toContain('NGN 12,345–45,678');
  expect(html).not.toMatch(/Preferred qualifications|Application deadline|Location|Required documents|private-data/);
});
