import { PageShell } from '@/components/PageShell';
import Link from 'next/link';
import { HiringProcess } from './HiringProcess';
import styles from './application.module.css';
import { Stage1ApplicationForm } from './Stage1ApplicationForm';
import { prisma } from '@/lib/prisma';
import { publicVacancyAvailability, publicVacancyLinkFilter } from '@/lib/hr/recruitment/vacancy-intake';
import { candidateIntakeSessionToken } from '@/lib/candidate-intake-session';
import { readVerifiedCandidateIntake } from '@/lib/hr/recruitment/candidate-intake-identity';
import { currentIntakePolicy, currentStagingIntakeFixture, STAGING_EMAIL_OTP } from '@/lib/hr/recruitment/candidate-intake-policy';
import { redeemCandidateAccessKey } from './actions';
import { requestCandidateEmailCode, verifyCandidateEmailCode } from './email-verification-actions';

export const dynamic = "force-dynamic";

export default async function Apply({ searchParams }: { searchParams: Promise<{ submitted?: string; vacancy?: string; proof?: string; emailVerification?: string }> }) {
  const params = await searchParams;
  const vacancy = params.vacancy ? await prisma.hrVacancy.findFirst({
    where: { ...publicVacancyLinkFilter, publicSlug: params.vacancy, organization: { slug: 'zentric-analytics' } },
  }) : null;
  const now = new Date();
  const availability = vacancy ? await publicVacancyAvailability(prisma, vacancy, now) : null;
  const organizationId = vacancy?.organizationId ?? (params.submitted ? (await prisma.hrOrganization.findUnique({
    where: { slug: 'zentric-analytics' }, select: { id: true },
  }))?.id : undefined);
  const stagingReceipt = params.submitted ? currentStagingIntakeFixture(process.env, now) : null;
  const proof = organizationId ? await readVerifiedCandidateIntake(
    prisma, organizationId, await candidateIntakeSessionToken(), now,
    vacancy?.id ?? (!params.vacancy ? stagingReceipt?.vacancyId : undefined),
  ) : null;
  const applicant = proof?.identity.applicant;
  const emailPolicy = vacancy && availability?.available ? await currentIntakePolicy(prisma, vacancy.organizationId, now, vacancy.id) : null;
  const selfService = emailPolicy?.identityMode === STAGING_EMAIL_OTP;
  const receipt = proof && params.submitted ? await prisma.jobApplication.findFirst({
    where: { organizationId: proof.identity.organizationId, candidateIdentityId: proof.identity.id, applicantId: proof.identity.applicantId,
      ...(stagingReceipt ? { vacancyId: stagingReceipt.vacancyId } : {}),
      OR: [{ applicationReference: params.submitted }, { applicationId: params.submitted }] },
    select: { applicationReference: true, applicationId: true },
  }) : null;

  return (
    <PageShell
      header={
        <header className={styles.masthead}>
          <div className={styles.mastheadInner}>
            <div className={styles.brandArea}>
              <Link href="/" className={styles.wordmark}>Zentric <span>Analytics</span></Link>
              <span className={styles.careersLabel}>Careers</span>
            </div>
            <Link href="/careers" className={styles.back}>← <span>Back to careers</span></Link>
          </div>
        </header>
      }
      footer={
        <footer className={styles.footer}>
          <span>Zentric Analytics</span>
          <span>Candidate application · Initial application</span>
        </footer>
      }
    >
      <div className={styles.page}>
        <div className={styles.workspace}>
          <HiringProcess />
          <div className={styles.formColumn}>
            <header className={styles.intro}>
              <p className={styles.stageLabel}>Stage 1 of 8</p>
              <h1>Initial application</h1>
              <p className={styles.introText}>Share your details, experience and CV. <strong>This submits Stage 1 for review.</strong> You can proceed to Stage 2 after approval.</p>
              {!params.submitted && <p className={styles.requiredNote}><span>*</span> Required fields</p>}
            </header>
            {receipt ? (
              <div className={styles.received} role="status">
                <h2 className="break-words text-2xl font-bold">Stage 1 application received</h2>
                <p className="mt-3 break-words">Your Application ID is <strong className="break-all">{receipt.applicationReference ?? receipt.applicationId}</strong>. Keep it safe; you will need it with your email to track your application. Recruitment updates and any next steps will be sent to that email.</p>
              </div>
            ) : vacancy && availability?.available ? (
              applicant?.firstName && applicant.lastName ? <Stage1ApplicationForm vacancy={{
                publicSlug: vacancy.publicSlug, title: vacancy.title, vacancyNumber: vacancy.vacancyNumber,
                applicationDeadline: vacancy.applicationDeadline,
              }}
                verifiedApplicant={{ firstName: applicant.firstName, lastName: applicant.lastName, email: applicant.email }} /> : selfService ? (
                <section className="space-y-5 rounded-xl border p-5" aria-label="Email verification">
                  <h2 className="text-xl font-semibold">Verify your email</h2>
                  <p>Enter your name and email to receive a six-digit verification code. You do not need an access key from recruitment.</p>
                  {params.emailVerification === 'requested' && <p role="status">If your email can receive verification messages in this environment, a code will arrive shortly. Check your inbox and spam folder.</p>}
                  {params.emailVerification === 'invalid' && <p role="alert">Enter a valid name and email and confirm consent.</p>}
                  {params.emailVerification === 'unavailable' && <p role="alert">The code could not be accepted. Check the code or request a new one. If you have an existing application, use the tracking page.</p>}
                  <form action={requestCandidateEmailCode} className="space-y-3">
                    <input type="hidden" name="vacancySlug" value={vacancy.publicSlug} />
                    <label className="block font-semibold">First name<input className="input mt-1" name="firstName" autoComplete="given-name" maxLength={80} required /></label>
                    <label className="block font-semibold">Last name<input className="input mt-1" name="lastName" autoComplete="family-name" maxLength={80} required /></label>
                    <label className="block font-semibold">Email<input className="input mt-1" name="email" type="email" autoComplete="email" maxLength={254} required /></label>
                    <label className="flex items-start gap-2"><input name="consent" type="checkbox" required /> I agree that my name and email may be processed to verify my mailbox and start my job application.</label>
                    <button className="btn btn-primary" type="submit">Send verification code</button>
                  </form>
                  {(params.emailVerification === 'requested' || params.emailVerification === 'unavailable') && <form action={verifyCandidateEmailCode} className="space-y-3">
                    <input type="hidden" name="vacancySlug" value={vacancy.publicSlug} />
                    <label className="block font-semibold">Verification code<input className="input mt-1" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required /></label>
                    <button className="btn btn-primary" type="submit">Verify email and continue</button>
                  </form>}
                  <p className="text-sm">Codes expire after 10 minutes. Email verification does not replace the identity review at Stage 2.</p>
                  <Link className="underline" href="/track">Track an existing application</Link>
                </section>
              ) : (
                <form action={redeemCandidateAccessKey} className="space-y-3 rounded-xl border p-5">
                  <h2 className="text-xl font-semibold">Verify applicant identity</h2>
                  {params.proof === 'unavailable' && <p role="alert">The access key could not be accepted. Check the key or contact recruitment.</p>}
                  <input type="hidden" name="vacancySlug" value={vacancy.publicSlug} />
                  <label className="block font-semibold">Applicant access key
                    <input className="input mt-1" name="accessKey" type="password" autoComplete="off" required maxLength={64} />
                  </label>
                  <button className="btn btn-primary" type="submit">Verify access key</button>
                </form>
              )
            ) : (
              <section className="space-y-3 rounded-xl border p-5" aria-label="Application availability">
                {vacancy && <h2 className="text-xl font-semibold">{vacancy.title}</h2>}
                <p>{vacancy ? availability?.label : 'Choose an advertised vacancy that is accepting applications.'}</p>
                <Link className="font-semibold underline" href="/careers#open-roles-heading">View advertised vacancies</Link>
              </section>
            )}
          </div>
        </div>
      </div>
    </PageShell>
  );
}
