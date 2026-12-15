import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';

type TenantApplication = { organizationId: string; applicationId: string };

export class AgreementRevisionBlocked extends Error {
  constructor(message: string) { super(message); this.name = "AgreementRevisionBlocked"; }
}

function stableJson(value: Prisma.JsonValue): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key] ?? null)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function agreementContentDigest(
  acceptedOfferVersionId: string,
  content: { title: string; agreementText: string; roleSchedule: Prisma.JsonValue },
) {
  const text = stableJson({ acceptedOfferVersionId, title: content.title, agreementText: content.agreementText, roleSchedule: content.roleSchedule });
  return createHash('sha256').update(text).digest('hex');
}

export async function requireAgreementOffer(tx: Prisma.TransactionClient, input: TenantApplication) {
  const offer = await tx.hrRecruitmentOffer.findFirstOrThrow({
    where: { applicationId: input.applicationId, organizationId: input.organizationId, status: 'ACCEPTED' },
    include: { acceptedVersion: true, approvals: { where: { decision: 'APPROVED' } } },
  });
  const application = await tx.jobApplication.findFirstOrThrow({
    where: { id: input.applicationId, organizationId: input.organizationId, deletedAt: null },
    select: { applicantId: true },
  });
  const acceptance = offer.acceptedVersionId ? await tx.hrRecruitmentOfferAcceptance.findUnique({ where: { offerVersionId: offer.acceptedVersionId } }) : null;
  if (!offer.acceptedVersion || acceptance?.applicantId !== application.applicantId || acceptance.offerId !== offer.id ||
      acceptance.offerVersionId !== offer.acceptedVersion.id ||
      !offer.approvals.some(approval => approval.offerVersionId === offer.acceptedVersion!.id)) {
    throw new Error('The agreement requires the current approved offer accepted by this candidate.');
  }
  const contractualDate = offer.acceptedVersion.startLocalDate ?? offer.acceptedVersion.startDate?.toISOString().slice(0, 10);
  if (!contractualDate) throw new Error('The accepted offer requires a reconciled employment start before preparing an agreement.');
  return offer.acceptedVersion;
}

export async function requireSignedAgreementRevision(tx: Prisma.TransactionClient, input: TenantApplication & {
  offerVersionId: string;
  expectedSubmissionId?: string;
}) {
  const application = await tx.jobApplication.findFirstOrThrow({
    where: { id: input.applicationId, organizationId: input.organizationId, deletedAt: null },
    include: {
      employmentAgreement: { include: { activeRevision: true } },
      stages: {
        where: { stageOrder: 5 },
        include: { submissions: { orderBy: { version: 'desc' }, take: 1, include: { signature: true } } },
      },
    },
  });
  const agreement = application.employmentAgreement;
  const revision = agreement?.activeRevision;
  const stage = application.stages[0];
  const submission = stage?.submissions[0];
  if (!agreement || !revision || !stage || !submission || !submission.signature?.confirmed ||
      revision.agreementId !== agreement.id || revision.acceptedOfferVersionId !== input.offerVersionId ||
      revision.contentDigest !== agreementContentDigest(input.offerVersionId, revision) ||
      submission.agreementRevisionId !== revision.id ||
      (input.expectedSubmissionId !== undefined && submission.id !== input.expectedSubmissionId)) {
    throw new AgreementRevisionBlocked('An exact signed agreement revision is required. Legacy evidence requires reconciliation.');
  }
  return { agreement, revision, stage, submission };
}

export async function requireApprovedAgreementRevision(tx: Prisma.TransactionClient, input: TenantApplication & { offerVersionId: string }) {
  const signed = await requireSignedAgreementRevision(tx, input);
  const decision = await tx.stageApproval.findFirst({
    where: { stageId: signed.stage.id, action: 'Approved', reviewedSubmissionId: signed.submission.id },
    select: { id: true },
  });
  if (signed.agreement.status !== 'Approved' || signed.stage.status !== 'Approved' || !decision) {
    throw new AgreementRevisionBlocked('The current immutable agreement and signature need an attributable approval.');
  }
  return { agreementRevisionId: signed.revision.id, submissionId: signed.submission.id, approvalId: decision.id, contentDigest: signed.revision.contentDigest };
}
