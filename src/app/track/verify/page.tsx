import { PageShell } from '@/components/PageShell';
import { CandidateHeader, CandidateFooter } from '../../careers/CandidateLayout';
import styles from '../portal/portal-layout.module.css';
import { VerifyCodeForm } from './VerifyCodeForm';

type VerifySearchParams = Promise<Record<string, string | undefined>>;

export default async function TrackVerify({ searchParams }: { searchParams: VerifySearchParams }) {
  const params = await searchParams;

  return (
    <div className={styles.shell} data-recruitment-layout="stage">
      <PageShell header={<CandidateHeader />} footer={<CandidateFooter>Candidate application · Secure tracking</CandidateFooter>}>
        <section className={styles.access}>
        <VerifyCodeForm
          applicationId={params.applicationId}
          email={params.email}
          requested={params.requested === '1'}
          verifiedFailed={params.verified === '0'}
        />
        </section>
      </PageShell>
    </div>
  );
}
