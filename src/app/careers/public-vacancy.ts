import type { HrVacancy, Prisma } from '@prisma/client';
import { publicVacancyFilter } from '@/lib/hr/recruitment/vacancy-intake';

// Only the Careers listing policy grants access to details. Old application
// links have a broader status policy for explaining paused or cancelled intake.
export const careersVacancyQuery = {
  where: { ...publicVacancyFilter, organization: { slug: 'zentric-analytics' } },
  select: {
    vacancyNumber: true, title: true, publicSlug: true, description: true,
    employmentType: true, workMode: true, locationLabel: true,
    publicSalary: true, salaryMinimum: true, salaryMaximum: true, currency: true,
    // These fields are needed by publicVacancyAvailability on the server.
    id: true, organizationId: true, status: true, publishedAt: true, careersVisible: true,
    opensAt: true, applicationDeadline: true, numberOfOpenings: true, filledOpenings: true,
    applicationLimit: true, hiringTeamId: true, responsibleHrTeamId: true,
    responsibleHrUserId: true, intakeHrFallbackEnabled: true,
  },
} satisfies Prisma.HrVacancyFindManyArgs;

const amount = new Intl.NumberFormat('en-NG', { maximumFractionDigits: 2 });

function formatAmount(value: Prisma.Decimal | null) {
  // Preserve the database decimal precision even beyond Number.MAX_SAFE_INTEGER.
  if (value == null) return null;
  const [whole, fraction] = value.toString().split('.');
  return amount.format(BigInt(whole)) + (fraction ? `.${fraction}` : '');
}

export function publicSalaryLabel(vacancy: Pick<HrVacancy, 'publicSalary' | 'salaryMinimum' | 'salaryMaximum' | 'currency'>) {
  if (!vacancy.publicSalary) return null;
  const minimum = formatAmount(vacancy.salaryMinimum);
  const maximum = formatAmount(vacancy.salaryMaximum);
  if (minimum && maximum) return `${vacancy.currency} ${minimum === maximum ? minimum : `${minimum}–${maximum}`}`;
  if (minimum) return `From ${vacancy.currency} ${minimum}`;
  if (maximum) return `Up to ${vacancy.currency} ${maximum}`;
  return null;
}
