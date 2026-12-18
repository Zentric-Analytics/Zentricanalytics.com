import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const listPage = readFileSync('src/app/admin/applications/RecruitmentList.tsx', 'utf8');
const detailPage = readFileSync('src/app/admin/applications/[id]/RecruitmentDetail.tsx', 'utf8');
const deletedPage = readFileSync('src/app/admin/applications/deleted/RecruitmentArchive.tsx', 'utf8');
const documentActions = readFileSync('src/app/admin/applications/[id]/AdminDocumentActions.tsx', 'utf8');
const candidatePortal = readFileSync('src/app/track/portal/page.tsx', 'utf8');

describe('production admin hiring dashboard source checks', () => {
  it('keeps all HR profile content fully readable without clipped controls', () => {
    const styles = readFileSync('src/app/globals.css', 'utf8');

    expect(detailPage).toContain('admin-workspace');
    expect(listPage).toContain('admin-workspace');
    expect(detailPage).toContain('[overflow-wrap:anywhere]');
    expect(styles).toContain('.admin-workspace .btn');
    expect(styles).toContain('height:auto');
    expect(styles).toContain('white-space:normal');
  });

  it('active applications page exposes real profile navigation and wired filters', () => {
    expect(listPage).toContain('Recruitment &amp; Pre-hire');
    expect(listPage).toContain('View full profile');
    expect(listPage).toContain('href={`/hr/recruitment/${application.id}`}');
    expect(listPage).toContain('currentStageOrder: stageFilter');
    expect(listPage).toContain('status: statusFilter');
    expect(listPage).toContain('summarizeRecruitment(applications)');
    expect(listPage).toContain('oversightStageOptions as stageOptions');
    expect(listPage).toContain('oversightStatusOptions as statusOptions');
    expect(listPage).toContain('Applications shown');
    expect(listPage).toContain('up to 50 applications');
    expect(listPage).toContain('{hired}');
    expect(listPage).not.toContain('<option>All stages</option>');
    expect(listPage).not.toContain('deleted=all');
  });

  it('detail page has a profile workspace, stage progress, organized stage sections, and danger zone', () => {
    expect(detailPage).toContain('← Back to applications');
    expect(detailPage).toContain('Profile summary');
    expect(detailPage).toContain('Stage timeline / progress');
    expect(detailPage).toContain('Stage 1 Application');
    expect(detailPage).toContain('Stage 2 identity verification');
    expect(detailPage).toContain('Stage 3 Screening / Interview / Assessment');
    expect(detailPage).toContain('Stage 4 Offer Stage');
    expect(detailPage).toContain('Stage 5 Agreement / onboarding');
    expect(detailPage).toContain('Danger zone');
    expect(detailPage).not.toContain('JSON.stringify(stageOneSubmission.payload');
  });

  it('loads candidate submissions in descending version order for review', () => {
    const detailQuery = detailPage.slice(detailPage.indexOf('const application = await prisma.jobApplication.findUnique'));
    expect(detailQuery).toMatch(/submissions:\s*\{\s*orderBy:\s*\{\s*version:\s*"desc"\s*\}/);
  });

  it('document controls remain admin-only and candidate pages do not expose applicant document links', () => {
    expect(detailPage).toContain('AdminDocumentActions');
    expect(detailPage).toContain('/api/admin/applications/${application.id}/uploads/${uploadedDocument.id}');
    expect(documentActions).toContain('credentials: "same-origin"');
    expect(candidatePortal).not.toContain('/api/admin/applications/');
    expect(candidatePortal).not.toContain('storageKey');
  });

  it('deleted applications page keeps real view, restore, and destructive delete controls', () => {
    expect(deletedPage).toContain('Deleted applications');
    expect(deletedPage).toContain('View full profile');
    expect(deletedPage).toContain('restoreApplicationAction');
    expect(deletedPage).toContain('permanentlyDeleteApplicationAction');
    expect(deletedPage).toContain('Permanently delete');
    expect(deletedPage).toContain('No deleted applications');
  });

  it('does not render conflict markers or sensitive tokens in scoped admin pages', () => {
    const scoped = [listPage, detailPage, deletedPage].join('\n');
    for (const marker of ['<<<<<<<', '=======', '>>>>>>>']) expect(scoped).not.toContain(marker);
    for (const unsafe of ['OTP', 'sessionToken', 'apiKey', 'storageKey}', 'private upload path']) expect(scoped).not.toContain(unsafe);
  });
});
