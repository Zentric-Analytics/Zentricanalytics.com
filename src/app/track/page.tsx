import { CandidateTrackerFrame } from './CandidateTrackerFrame';
import { Section } from '@/components/Section';
import { TrackForms } from './TrackForms';

type TrackSearchParams = Promise<Record<string, string | undefined>>;

export default async function Track({ searchParams }: { searchParams: TrackSearchParams }) {
  const params = await searchParams;

  return (
    <CandidateTrackerFrame>
      <Section eyebrow="Secure tracking" title="Track your application securely." className="za-task-section">
        <TrackForms
          applicationId={params.applicationId}
          email={params.email}
          limited={params.limited === '1'}
          error={params.error === '1'}
        />
      </Section>
    </CandidateTrackerFrame>
  );
}
