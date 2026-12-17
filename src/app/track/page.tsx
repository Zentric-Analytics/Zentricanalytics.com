import { PageShell } from '@/components/PageShell';
import { CandidateHeader, CandidateFooter } from '../careers/CandidateLayout';
import styles from './portal/portal-layout.module.css';
import { TrackForms } from './TrackForms';

type TrackSearchParams = Promise<Record<string, string | undefined>>;

export default async function Track({ searchParams }: { searchParams: TrackSearchParams }) {
  const params = await searchParams;

  return (
    <div className={styles.shell} data-recruitment-layout="stage">
      <PageShell header={<CandidateHeader />} footer={<CandidateFooter>Candidate application · Secure tracking</CandidateFooter>}>
        <section className={styles.access}>
        <TrackForms
          applicationId={params.applicationId}
          email={params.email}
          limited={params.limited === '1'}
          error={params.error === '1'}
        />
        </section>
      </PageShell>
    </div>
  );
}
