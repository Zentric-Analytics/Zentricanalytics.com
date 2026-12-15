import type { Prisma } from '@prisma/client';
import { ArrowRight, Banknote, BriefcaseBusiness, CalendarClock, Laptop, MapPin, Users, type LucideIcon } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { PageShell } from '@/components/PageShell';
import { publicVacancyAvailability } from '@/lib/hr/recruitment/vacancy-intake';
import { prisma } from '@/lib/prisma';
import candidate from '../../apply/application.module.css';
import { CandidateFooter, CandidateHeader } from '../CandidateLayout';
import { careersVacancyQuery, publicSalaryLabel } from '../public-vacancy';
import { vacancyDeadline } from '../vacancy-deadline';
import styles from './vacancy.module.css';

export const dynamic = 'force-dynamic';

type VacancyProps = { params: Promise<{ slug: string }> };

// Share one visibility-checked lookup between metadata and content per request.
const readVacancy = cache(async (slug: string) => {
  const vacancy = await prisma.hrVacancy.findFirst({
    where: { ...careersVacancyQuery.where, publicSlug: slug },
    select: {
      ...careersVacancyQuery.select,
      responsibilities: true, minimumQualifications: true, preferredQualifications: true, requiredDocuments: true,
    },
  });
  if (!vacancy) notFound();
  return vacancy;
});

export async function generateMetadata({ params }: VacancyProps): Promise<Metadata> {
  const { title, publicSlug } = await readVacancy((await params).slug);
  const url = `/careers/${encodeURIComponent(publicSlug)}`;
  return { title, alternates: { canonical: url }, openGraph: { title, url } };
}

function VacancyList({ title, items }: { title: string; items: Prisma.JsonValue }) {
  if (!Array.isArray(items)) return null;
  const lines = items.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()));
  if (!lines.length) return null;
  return (
    <section>
      <h2>{title}</h2>
      <ul>{lines.map((line, index) => <li key={index}>{line}</li>)}</ul>
    </section>
  );
}

function Detail({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt><Icon aria-hidden="true" size={18} strokeWidth={1.8} />{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const employmentTypes = {
  FULL_TIME: 'Full-time', PART_TIME: 'Part-time', CONTRACT: 'Contract', INTERN: 'Internship', TEMPORARY: 'Temporary',
};
const workModes = { ONSITE: 'On-site', HYBRID: 'Hybrid', REMOTE: 'Remote' };

export default async function VacancyPage({ params }: VacancyProps) {
  const vacancy = await readVacancy((await params).slug);
  const { available, label } = await publicVacancyAvailability(prisma, vacancy, new Date());
  const salary = publicSalaryLabel(vacancy);
  const deadline = vacancy.applicationDeadline;

  return (
    <div className={candidate.page}>
      <PageShell header={<CandidateHeader />} footer={<CandidateFooter>Careers · Vacancy details</CandidateFooter>}>
        <article className={styles.vacancy}>
          <header className={styles.heading}>
            <div>
              <p className={styles.reference}>
                {vacancy.vacancyNumber}
                <span className={available ? styles.open : styles.closed}>{available ? 'Applications open' : label}</span>
              </p>
              <h1>{vacancy.title}</h1>
            </div>
            {available ? (
              <Link className={`${candidate.submit} ${styles.apply}`} href={`/apply?vacancy=${encodeURIComponent(vacancy.publicSlug)}`}>
                Apply for this role <ArrowRight size={17} aria-hidden="true" />
              </Link>
            ) : (
              <button type="button" className={`${candidate.submit} ${styles.apply}`} disabled>Apply for this role</button>
            )}
          </header>
          <div className={styles.columns}>
            <div className={styles.description}>
              <section>
                <h2>Job description</h2>
                <p>{vacancy.description}</p>
              </section>
              <VacancyList title="Duties and responsibilities" items={vacancy.responsibilities} />
              <VacancyList title="Minimum qualifications" items={vacancy.minimumQualifications} />
              <VacancyList title="Preferred qualifications" items={vacancy.preferredQualifications} />
            </div>
            <aside className={styles.overview} aria-labelledby="vacancy-overview">
              <section>
                <h2 id="vacancy-overview">Vacancy overview</h2>
                <dl>
                  <Detail icon={BriefcaseBusiness} label="Employment type">{employmentTypes[vacancy.employmentType]}</Detail>
                  <Detail icon={Laptop} label="Work mode">{workModes[vacancy.workMode]}</Detail>
                  {vacancy.locationLabel && <Detail icon={MapPin} label="Location">{vacancy.locationLabel}</Detail>}
                  {salary && <Detail icon={Banknote} label="Salary">{salary}</Detail>}
                  {available && <Detail icon={Users} label="Available openings">{vacancy.numberOfOpenings - vacancy.filledOpenings}</Detail>}
                  {deadline && (
                    <Detail icon={CalendarClock} label="Application deadline">
                      <time dateTime={deadline.toISOString()}>{vacancyDeadline.format(deadline)}</time>
                    </Detail>
                  )}
                </dl>
              </section>
              <VacancyList title="Required documents" items={vacancy.requiredDocuments} />
            </aside>
          </div>
        </article>
      </PageShell>
    </div>
  );
}
