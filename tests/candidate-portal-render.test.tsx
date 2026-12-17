import React from 'react';
import { readFileSync, existsSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { stages } from '@/lib/hiring';
import { PortalFeedback } from '@/app/track/portal/PortalFeedback';
import { candidateUploadsTooLarge, CANDIDATE_TOTAL_UPLOAD_BYTES } from '@/lib/candidate-upload-limits';

const mocks = vi.hoisted(() => ({ access: vi.fn(), offer: vi.fn(), token: vi.fn(), handover: vi.fn(), stage2Correction: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ prisma: {
  applicationAccessCode: { findFirst: mocks.access }, hrRecruitmentOffer: { findUnique: mocks.offer },
  hrRecruitmentHandover: { findFirst: mocks.handover }, hrRecruitmentRequirementDefinition: { findMany: async () => [{id: "elig", key: "RIGHT_TO_WORK"}] }, hrAssessment: { findMany: async () => [] },
  stageApproval: { findFirst: async () => null },
} }));
vi.mock('@/lib/hr/recruitment/stage2-corrections', () => ({ loadStage2Correction: mocks.stage2Correction }));
vi.mock('@/lib/candidate-session', () => ({ candidateSessionToken: mocks.token }));
vi.mock('@/lib/hr/recruitment/candidate-interviews', () => ({ loadCandidateInterviews: async () => [] }));
vi.mock('@/app/track/actions', () => ({ submitHistoricalEligibilityEvidence: vi.fn(), submitHistoricalIdentityEvidence: vi.fn(), submitStage2: vi.fn(), submitStage3: vi.fn(), submitStage5: vi.fn(), submitStage6: vi.fn(), submitStage7: vi.fn(), submitOfferDecision: vi.fn(), submitGovernedDocumentReplacement: vi.fn(), signOutCandidate: vi.fn(), submitStageOneCorrection: vi.fn(), requestCandidateException: vi.fn(), withdrawCandidateApplication: vi.fn(), requestAccessCode: vi.fn(), verifyAccessCode: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw new Error(`redirect:${url}`); } }));

import Portal from '@/app/track/portal/page';
import Track from '@/app/track/page';
import TrackVerify from '@/app/track/verify/page';
const application = (order = 2) => ({ id: 'app', applicationId: 'SYNTHETIC-001', organizationId: null,
  applicant: { fullName: 'Synthetic Candidate', email: 'candidate@example.invalid' }, roleAppliedFor: 'Engineer',
  currentStageOrder: order, status: 'Candidate Information Required', offer: null, employmentAgreement: null, documents: [],
  stages: stages.map(stage => ({ id: `stage-${stage.order}`, stageKey: stage.key, stageOrder: stage.order,
    status: stage.order < order ? 'Approved' : stage.order === order ? 'Available' : 'Locked', submissions: [], metadata: null })),
});
beforeEach(() => {
  vi.clearAllMocks(); mocks.handover.mockResolvedValue(null); mocks.token.mockResolvedValue('secret-cookie-token');
  mocks.access.mockResolvedValue({ application: application() }); mocks.offer.mockResolvedValue(null); mocks.stage2Correction.mockResolvedValue(null);
});
async function render(params: { stage?: string; error?: string; success?: string; session?: string } = {}) {
  return renderToStaticMarkup(await Portal({ searchParams: Promise.resolve(params) }));
}
it('renders a single Stage 1-style workspace and never emits session credentials', async () => {
  const html = await render();
  expect(html).toContain('data-recruitment-layout="stage"');
  expect(html).toContain('1 of 8 completed');
  expect(html).not.toContain('id="portal-progress-title"');
  expect(html).not.toContain('Choose another stage');
  expect(html).toContain('name="fullLegalName"'); expect(html).toContain('Submit Stage 2');
  expect(html).not.toContain('secret-cookie-token'); expect(html).not.toContain('name="session"'); expect(html).not.toContain('?session=');
  expect(html).toContain('/track/portal?stage=1#selected-stage-title');
});
it.each(['stage2_validation', 'stage3_submit_failed', 'replacement_file_invalid', 'offer_expired', 'stage5_not_open', 'unexpected'])('renders safe feedback for %s', async error => {
  const html = await render({ error }); expect(html).toContain('role="alert"'); expect(html).not.toContain(`>${error}<`);
});
it('renders explicit submission confirmation', async () => {
  expect(await render({ success: 'stage2_submitted' })).toContain('Your candidate information has been submitted for review.');
});
it('shows Stage 2 approval and the Stage 3 preparation notice until instructions are released', async () => {
  const app = application(3);
  mocks.access.mockResolvedValue({ application: app });
  const waiting = await render();
  expect(waiting).toContain('Approved');
  expect(waiting).toContain('Preparing');
  expect(waiting).toContain('Your screening information is being prepared');
  expect(waiting).not.toContain('Submit Stage 3');
  expect(waiting).not.toContain('name="availability"');
  Object.assign(app.stages[2], { status: 'In Progress', metadata: {
    releasedAt: '2031-04-03T12:00:00Z', title: 'Published screening', instructions: 'Please confirm your availability.',
  } });
  const released = await render();
  expect(released).toContain('Published screening');
  expect(released).toContain('Submit Stage 3');
  expect(released).not.toContain('Your screening information is being prepared');
});
it('keeps rejected stages selectable and labels their action truthfully', async () => {
  const app = application(); app.stages[2].status = 'Rejected'; mocks.access.mockResolvedValue({ application: app });
  const html = await render();
  expect(html).toContain('Rejected');
  expect(html).toContain('/track/portal?stage=3#selected-stage-title');
  expect(html).not.toContain('/track/portal?stage=4#selected-stage-title');
});
it('uses the existing stage access rules in the hiring process', async () => {
  const html = await render();
  expect(html).toContain('The hiring process · 8 stages');
  expect(html).toContain('/track/portal?stage=1#selected-stage-title');
  expect(html).toContain('/track/portal?stage=2#selected-stage-title');
  expect(html).not.toContain('/track/portal?stage=3#selected-stage-title');
  expect(await render({ stage: '1' })).toContain('The hiring process · 8 stages');
});
it('renders the stage description without changing which stage can be opened', async () => {
  const html = await render({ stage: '3' });
  expect(html).toContain(stages[1].applicantAction);
  expect(html).toContain('Required fields');
  expect(html).not.toContain(stages[2].applicantAction);
});
it('shows expiry recovery without querying candidate data when cookie is missing', async () => {
  mocks.token.mockResolvedValue(''); const html = await render();
  expect(html).toContain('Request passcode'); expect(mocks.access).not.toHaveBeenCalled();
  expect(html).toContain('Back to Careers');
  expect(html).toContain('data-recruitment-layout="stage"');
});
it('strips legacy query tokens instead of accepting or rendering them', async () => {
  await expect(render({ session: 'legacy-secret' })).rejects.toThrow('redirect:/track/portal');
  expect(mocks.access).not.toHaveBeenCalled();
});
it.each(['ISSUED', 'DECLINED', 'ACCEPTED'])('preserves the %s offer lifecycle without hiding post-acceptance stages', async status => {
  mocks.offer.mockResolvedValue({ status, activeVersion: { id: 'v1', version: 1, positionTitle: 'Engineer', currency: 'USD', salary: 10,
    payFrequency: 'MONTHLY', workMode: 'REMOTE', startDate: new Date('2098-12-07T17:00:00Z'), terms: { text: 'Synthetic terms' } } });
  const html = await render();
  expect(html.includes('id="selected-stage-title"')).toBe(status === 'ACCEPTED');
  expect(html).toContain('The hiring process · 8 stages');
  expect(html.includes('/track/portal?stage=1#selected-stage-title')).toBe(status === 'ACCEPTED');
  expect(html).not.toContain('Â'); expect(html).not.toContain('percentages are hidden once');
});
it('marks the offer as selected in the collapsed hiring process when it governs the page', async () => {
  mocks.offer.mockResolvedValue({ status: 'ISSUED', activeVersion: { id: 'v1', version: 1, positionTitle: 'Engineer', currency: 'USD', salary: 10,
    payFrequency: 'MONTHLY', workMode: 'REMOTE', startDate: new Date('2098-12-07T17:00:00Z'), terms: { text: 'Synthetic terms' } } });
  const html = await render();
  const mobileProcess = html.match(/<details[^>]*><summary>The hiring process · 8 stages<\/summary>[\s\S]*?<\/details>/)?.[0];
  expect(mobileProcess).toBeDefined();
  expect(mobileProcess).toMatch(/aria-current="step">(?:(?!<\/li>).)*>Offer Stage</);
  expect(mobileProcess).not.toContain('/track/portal?stage=');
});
it('escapes unknown feedback instead of reflecting arbitrary text', () => {
  expect(renderToStaticMarkup(<PortalFeedback error="<script>secret</script>" />)).not.toContain('secret');
});
it('accepts the combined limit and rejects two individually valid oversized uploads', () => {
  const form = new FormData(); form.set('one', new File([new Uint8Array(12 * 1024 * 1024)], 'one.pdf'));
  form.set('two', new File([new Uint8Array(12 * 1024 * 1024)], 'two.pdf'));
  expect(candidateUploadsTooLarge(form)).toBe(false);
  form.set('three', new File(['x'], 'three.pdf')); expect(candidateUploadsTooLarge(form)).toBe(true);
  expect(CANDIDATE_TOTAL_UPLOAD_BYTES).toBeLessThan(25 * 1024 * 1024);
});

it.each([1, 2, 3, 4, 5, 6, 7, 8])('uses the approved candidate shell for stage %i in actionable, review, completed, rejected and correction states', async order => {
  for (const status of ['Available', 'Submitted', 'Under Review', 'Approved', 'Completed', 'Rejected', 'Correction Requested']) {
    const app = application(order);
    app.stages[order - 1].status = status;
    mocks.access.mockResolvedValue({ application: app });
    const html = await render({ stage: String(order) });
    expect(html).toContain('data-recruitment-layout="stage"');
    expect(html).toContain('Back to Careers');
    expect(html).toContain('The hiring process · 8 stages');
    expect(html).toContain(`Stage ${order} of 8`);
    expect(html).not.toContain('id="portal-progress-title"');
    expect(html).not.toContain('Stage workspace');
  }
});

it('keeps a directly requested locked final approval read-only', async () => {
  const html = await render({ stage: '8' });
  expect(html).toContain('Stage 8 of 8');
  expect(html).toContain('Final HR approval unlocks after policy and access acknowledgements are approved.');
  expect(html).not.toContain('Submit onboarding for HR review');
});

it('removes the legacy UI source and never gates the candidate styles on viewport height or orientation', () => {
  const root = 'src/app/track/portal/';
  expect(existsSync(root + 'PortalProgress.tsx')).toBe(false);
  expect(existsSync(root + 'Stage1DownloadButton.tsx')).toBe(false);
  for (const file of ['portal-layout.module.css', 'portal-forms.module.css', 'portal-offer.module.css']) {
    const css = readFileSync(root + file, 'utf8');
    expect(css).not.toMatch(/min-height:\s*500px|orientation:\s*portrait|legacyOnly|legacyChrome|desktopOnly|legacyPendingCopy/);
  }
});
it('retains the Stage 1 correction form, private upload and signature controls', async () => {
  const app = application(1);
  Object.assign(app.stages[0], { status: 'Correction Requested', metadata: { stageOneCorrection: {
    submissionId: 's1', instructions: 'Update your resume and skills.', fields: ['cv', 'skills'],
  } }, submissions: [{ id: 's1', payload: { skills: 'Synthetic skill' } }] });
  mocks.access.mockResolvedValue({ application: app });
  const html = await render();
  expect(html).toContain('Update your resume and skills.');
  expect(html).toContain('name="expectedSubmissionId"');
  expect(html).toContain('name="cv"');
  expect(html).toContain('name="signatureName"');
  expect(html).toContain('Submit corrections');
});
it.each([[6, 'Submit onboarding for HR review'], [7, 'Submit acknowledgements for HR review']] as const)(
  'keeps Stage %i actionable and its electronic signature intact', async (order, button) => {
    mocks.access.mockResolvedValue({ application: application(order) });
    const html = await render({ stage: String(order) });
    expect(html).toContain(button);
    expect(html).toContain('name="signatureName"');
    expect(html).toContain('name="electronicSignatureConsent"');
  }
);

it('keeps secure access and verification separate in the same approved candidate shell', async () => {
  const access = renderToStaticMarkup(await Track({ searchParams: Promise.resolve({ limited: '1', error: '1' }) }));
  expect(access).toContain('data-recruitment-layout="stage"');
  expect(access).toContain('Please wait before requesting another code.');
  expect(access).toContain('name="applicationId"');
  expect(access).toContain('name="email"');
  expect(access).not.toContain('name="code"');
  const verify = renderToStaticMarkup(await TrackVerify({ searchParams: Promise.resolve({ requested: '1', verified: '0' }) }));
  expect(verify).toContain('data-recruitment-layout="stage"');
  expect(verify).toContain('The code is invalid or expired.');
  expect(verify).toContain('name="code"');
  expect(verify).toContain('Request a new code');
});

it('preserves a Stage 2 correction with existing document reuse and fresh signature', async () => {
  const app = application(2); app.stages[1].status = 'Correction Requested';
  mocks.access.mockResolvedValue({ application: app });
  mocks.stage2Correction.mockResolvedValue({ view: { submissionId: 's2', instructions: 'Update the identity document.',
    values: { fullLegalName: 'Synthetic Candidate' }, reusePrimary: true, reusePhoto: true, reuseSecondary: true }, reusable: {} });
  const html = await render();
  expect(html).toContain('Update the identity document.');
  expect(html).toContain('name="expectedCorrectionSubmissionId"');
  expect(html).toContain('name="reusePrimaryIdDocument"');
  expect(html).toContain('name="signatureName"');
});
it('shows released Stage 5 agreement terms and exact-revision signature form', async () => {
  const app = application(5);
  Object.assign(app, { employmentAgreement: { status: 'Released', activeRevision: {
    id: 'r1', version: 1, title: 'Synthetic agreement', releasedAt: new Date('2030-01-01'),
    agreementText: 'Synthetic agreement terms', roleSchedule: { roleOffered: 'Engineer' },
  } } });
  mocks.access.mockResolvedValue({ application: app });
  const html = await render();
  expect(html).toContain('Synthetic agreement terms');
  expect(html).toContain('Role schedule');
  expect(html).toContain('name="expectedAgreementRevisionId"');
  expect(html).toContain('name="signatureName"');
  expect(html).toContain('Submit signed agreement');
});

it.each([5, 6, 7, 8])('keeps the accepted offer inside Stage 4 when Stage %i is current', async order => {
  const app = application(order);
  if (order === 5) app.stages[4].status = 'Under Review';
  mocks.access.mockResolvedValue({ application: app });
  mocks.offer.mockResolvedValue({ status: 'ACCEPTED', activeVersion: {
    id: 'v1', version: 1, positionTitle: 'Engineer', currency: 'USD', salary: 10,
    payFrequency: 'MONTHLY', workMode: 'REMOTE', startDate: new Date('2098-12-07T17:00:00Z'),
    terms: { text: 'Private accepted terms' },
  } });
  expect(await render()).toContain(`Stage ${order} of 8`);
  for (let stage = 1; stage <= order; stage++) {
    const html = await render({ stage: String(stage) });
    expect(html).toContain(`Stage ${stage} of 8`);
    expect(html.includes('Private accepted terms')).toBe(stage === 4);
    expect(html.includes('Compensation:')).toBe(stage === 4);
    expect(html.includes('Identity verification ·')).toBe(order >= 6 && stage === 2);
    expect(html.includes('Employment eligibility review is not configured')).toBe(order > 6 && stage === 6);
    if (stage === 4) {
      expect(html.indexOf('Private accepted terms')).toBeGreaterThan(html.indexOf('id="selected-stage-title"'));
      expect(html).not.toContain('Accept exact offer');
    }
  }
});

it.each([6, 7, 8])('keeps a single requested eligibility upload under Stage %i', async order => {
  mocks.access.mockResolvedValue({ application: application(order) });
  mocks.handover.mockResolvedValue({ documentReviews: [], requirements: [{definitionId: 'elig', status: 'PENDING_SUBMISSION'}] });
  const html = await render({ stage: '6' });
  expect(html.includes('name="employmentEligibilityDocument"')).toBe(order === 6);
  expect(html.includes('name="eligibilityDocument"')).toBe(order !== 6);
  if (order !== 6) {
    const current = await render();
    expect(current).toContain('Needs attention');
    expect(current).not.toContain('name="eligibilityDocument"');
    expect(current).not.toContain('Identity verification ·');
  }
});

it('keeps the next stage free of previous decision details', async () => {
  mocks.access.mockResolvedValue({ application: application(5) });
  const html = await render({ success: 'offer_accepted' });
  expect(html).toContain('Stage 5 of 8');
  expect(html).toContain('Your response has been recorded.');
  expect(html).not.toContain('Your offer acceptance');
});

it('routes simultaneous replacement requests by submission, with the legacy upload fallback', async () => {
  const app = application(8);
  const owners = [1, 2, 3, 4, 5, 6, 7, 8, 2, 6];
  const documents = owners.map((order, index) => ({
    id: 'doc-' + index,
    kind: index === 8 ? 'Stage 2 Primary ID' : 'Attachment',
    applicantDocuments: index >= 8 ? [] : [{ submission: { stageId: app.stages[order - 1].id } }],
  }));
  mocks.access.mockResolvedValue({ application: { ...app, documents } });
  mocks.handover.mockResolvedValue({ requirements: [], documentReviews: documents.map((doc, i) => ({
    id: 'review-' + i, status: 'REPLACEMENT_REQUESTED', uploadedDocumentId: doc.id, reason: 'Private request ' + i,
  })) });
  for (const stage of stages) {
    const html = await render({ stage: String(stage.order) });
    expect(html.indexOf('Document replacement requested')).toBeGreaterThan(html.indexOf('id="selected-stage-title"'));
    owners.forEach((owner, i) => {
      expect(html.includes('Private request ' + i)).toBe(owner === stage.order);
      expect(html.includes('value="review-' + i + '"')).toBe(owner === stage.order);
    });
  }
});

it.each(stages)('isolates the $title page from unrelated forms and stored records', async ({ order }) => {
  const app = application(order);
  Object.assign(app.stages[0], { metadata: { stageOneCorrection: {
    submissionId: 'initial', instructions: 'Replace the initial CV', fields: ['cv'],
  } }, submissions: [{ id: 'initial', payload: {} }] });
  if (order === 1) app.stages[0].status = 'Correction Requested';
  app.stages[2] = Object.assign(app.stages[2], { metadata: {
    releasedAt: '2031-04-03T12:00:00Z', title: 'Screening exercise', instructions: 'Complete the exercise.',
  } });
  Object.assign(app, { employmentAgreement: { status: 'Released', activeRevision: {
    id: 'revision', version: 1, title: 'Agreement', releasedAt: new Date('2030-01-01'),
    agreementText: 'Confidential agreement terms', roleSchedule: { roleOffered: 'Engineer' },
  } } });
  mocks.access.mockResolvedValue({ application: app });
  mocks.offer.mockResolvedValue({ status: 'ACCEPTED', activeVersion: {
    version: 1, positionTitle: 'Engineer', currency: 'USD', salary: 10, startDate: new Date(),
    terms: { text: 'Confidential offer terms' },
  } });
  const html = await render({ stage: String(order) });
  const markers = ['Replace the initial CV', 'Submit Stage 2', 'Screening exercise', 'Confidential offer terms',
    'Confidential agreement terms', 'name="nextOfKinName"', 'name="privacyAcknowledgement"', 'Your application is in final HR review'];
  markers.forEach((marker, index) => expect(html.includes(marker), marker).toBe(index + 1 === order));
});

it('shows a rejected initial application without asking for another submission', async () => {
  const app = application(1);
  app.stages[0].status = 'Rejected';
  mocks.access.mockResolvedValue({ application: app });
  const html = await render();
  expect(html).toContain('Your initial application was not approved.');
  expect(html).not.toContain(stages[0].applicantAction);
  expect(html).not.toContain('Complete your initial application');
});
