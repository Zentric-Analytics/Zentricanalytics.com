import crypto from 'node:crypto';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (key: string) => state.cookies.has(key) ? { value: state.cookies.get(key)! } : undefined, set: (key: string, value: string) => state.cookies.set(key, value) }), headers: async () => new Headers() }));
import { prisma } from '../../src/lib/prisma';
import { createHrSession } from '../../src/lib/hr/auth/session';
import { sealHrCredential } from '../../src/lib/hr/auth/crypto';
import { sealContactPayload } from '../../src/lib/contact-crypto';
import { deliverContactEnquiry } from '../../src/lib/contact-enquiry';
import { handleContactEnquiry, requestContactDecision, approveContactDecision, reviewContactRetentionPolicy, approveContactRetentionPolicy, eraseContactPayload } from '../../src/lib/contact-governance';

beforeEach(() => {
  const url = new URL(process.env.DATABASE_URL!);
  expect([process.env.APP_ENV, url.hostname, url.port]).toEqual(['test', '127.0.0.1', '55439']);
  expect(['/za_mission_20261130', '/zentric_purge_acceptance_final', '/zentric_final_release_acceptance_20261214']).toContain(url.pathname);
  state.cookies.clear(); vi.stubEnv('CONTACT_RETENTION_DELETE_ENABLED', 'false');
});
afterEach(() => { state.cookies.clear(); vi.unstubAllEnvs(); });
afterAll(async () => { await prisma.$disconnect(); });
async function as(userId: string) { state.cookies.clear(); await createHrSession(userId); }
async function fixture() {
  const run = crypto.randomUUID();
  const org = await prisma.hrOrganization.create({ data: { slug: `contact-governance-${run}`, name: 'Synthetic governance tenant' } });
  const accessRole = await prisma.hrRole.create({ data: { organizationId: org.id, key: "AUDITOR", name: "Synthetic contact session role" } });
  const people: Record<string, string> = {};
  for (const [name, capabilities] of Object.entries({ support: ['SUPPORT', 'LEGAL', 'APPROVER'], legal: ['LEGAL', 'APPROVER'], secondLegal: ['LEGAL'], approver: ['APPROVER'], reviewer: ['PRIVACY_REVIEW', 'APPROVER'], operator: ['ERASURE_OPERATOR'], noGrant: [] })) {
    const user = await prisma.hrUser.create({ data: { organizationId: org.id, email: `${name}-${run}@example.test`, status: 'ACTIVE', mfaEnabled: true, mfaSecretEncrypted: sealHrCredential('JBSWY3DPEHPK3PXP') } });
    people[name] = user.id;
    await prisma.hrUserRole.create({ data: { userId: user.id, roleId: accessRole.id } });
    for (const capability of capabilities) await prisma.contactAuthorityGrant.create({ data: { organizationId: org.id, userId: user.id, capability, approvalRef: 'synthetic:explicit-fixture-grant', expiresAt: new Date(Date.now() + 86400000) } });
  }
  const keyEnv = { CONTACT_ENQUIRY_ENCRYPTION_KEYS: JSON.stringify({ synthetic: Buffer.alloc(32, 8).toString('base64') }), CONTACT_ENQUIRY_ACTIVE_KEY_ID: 'synthetic' };
  const create = (extra: Record<string, unknown> = {}) => prisma.contactEnquiry.create({ data: { id: crypto.randomUUID(), organizationId: org.id, contentHash: 'synthetic-hash', payloadEncrypted: sealContactPayload('Synthetic private enquiry to be redacted', keyEnv), recipient: 'synthetic@example.test', status: 'FAILED', lifecycleState: 'ACTIVE', createdAt: new Date('2025-01-01Z'), lastHandledAt: new Date('2025-01-01Z'), jurisdictionCode: 'NG', legalHold: false, investigation: false, ...extra } });
  const row = await create();
  async function policy(jurisdictionCode = 'NG', months = 6) {
    await as(people.reviewer);
    const review = await reviewContactRetentionPolicy({ jurisdictionCode, timezone: jurisdictionCode === 'NG' ? 'Africa/Lagos' : 'Europe/London', version: 1, months, anchor: 'PURPOSE_COMPLETION', legalBasisRef: 'synthetic:qualified-legal-basis', professionalVerificationRef: 'synthetic:professional-attestation', effectiveFrom: new Date('2025-01-01Z') });
    await expect(approveContactRetentionPolicy(review.id)).rejects.toThrow('CONTACT_GOVERNANCE_DENIED');
    await as(people.approver);
    return approveContactRetentionPolicy(review.id);
  }
  return { org, people, row, create, policy };
}

it('accepts an evidence-backed owner policy decision through authorized internal preparation and distinct final approval without claiming an external credential', async () => {
  const f = await fixture(); await as(f.people.reviewer);
  // Compatibility column names are retained; a reference is evidence of the
  // owner decision, not a fabricated professional licence or statutory waiver.
  const review = await reviewContactRetentionPolicy({ jurisdictionCode: 'NG', timezone: 'Africa/Lagos', version: 1, months: 6, anchor: 'PURPOSE_COMPLETION', legalBasisRef: 'NDPC:GAID2025:49.3:APPLICABLE-FIXTURE', professionalVerificationRef: 'OWNER:ODR007:SYNTHETIC-POLICY-DECISION', effectiveFrom: new Date('2026-01-01Z') });
  await expect(approveContactRetentionPolicy(review.id)).rejects.toThrow('CONTACT_GOVERNANCE_DENIED');
  await as(f.people.approver); const result = await approveContactRetentionPolicy(review.id);
  const policy = await prisma.contactRetentionPolicy.findUniqueOrThrow({ where: { id: result.id } });
  expect(policy.independentApprovedById).toBe(f.people.approver);
  expect(policy.professionalVerificationRef).toBe('OWNER:ODR007:SYNTHETIC-POLICY-DECISION');
  expect(policy.months).toBe(6);
  expect(await prisma.hrAuditEvent.count({ where: { organizationId: f.org.id, action: 'contact.policy.approved' } })).toBe(1);
  expect(process.env.CONTACT_RETENTION_DELETE_ENABLED).toBe('false');
  await expect(eraseContactPayload({ id: f.row.id, expectedVersion: 0, policyId: result.id })).rejects.toThrow('CONTACT_ERASURE_ACTIVATION_REQUIRED');
});

it('denies missing capability, foreign tenants and missing MFA even for an existing administrator', async () => {
  const f = await fixture();
  const close = () => handleContactEnquiry({ id: f.row.id, expectedVersion: 0, action: 'CLOSE', purposeCompleted: true, reasonRef: 'synthetic:close' });
  await expect(close()).rejects.toThrow('CONTACT_GOVERNANCE_DENIED');
  const role = await prisma.hrRole.create({ data: { organizationId: f.org.id, key: 'ADMIN', name: 'Synthetic administrator without Legal delegation' } });
  await prisma.hrUserRole.create({ data: { userId: f.people.noGrant, roleId: role.id } });
  await as(f.people.noGrant); await expect(close()).rejects.toThrow('CONTACT_GOVERNANCE_DENIED');
  const foreign = await fixture(); await as(foreign.people.support);
  await expect(close()).rejects.toThrow('STALE_OR_NOT_FOUND');
  await prisma.hrUser.update({ where: { id: f.people.support }, data: { mfaEnabled: false } });
  await as(f.people.support); await expect(close()).rejects.toThrow('CONTACT_GOVERNANCE_DENIED');
  expect((await prisma.contactEnquiry.findUniqueOrThrow({ where: { id: f.row.id } })).governanceVersion).toBe(0);
});

it('records close/reopen/review atomically with30day reviews and rejects stale versions', async () => {
  const f = await fixture(); await as(f.people.support);
  await expect(handleContactEnquiry({ id: f.row.id, expectedVersion: 0, action: 'CLOSE', reasonRef: 'synthetic:no-purpose-attestation' })).rejects.toThrow('CONTACT_PURPOSE_COMPLETION_REQUIRED');
  await handleContactEnquiry({ id: f.row.id, expectedVersion: 0, action: 'CLOSE', purposeCompleted: true, reasonRef: 'synthetic:resolved' });
  await expect(handleContactEnquiry({ id: f.row.id, expectedVersion: 0, action: 'REOPEN', reasonRef: 'synthetic:stale' })).rejects.toThrow('STALE_OR_NOT_FOUND');
  await handleContactEnquiry({ id: f.row.id, expectedVersion: 1, action: 'REOPEN', reasonRef: 'synthetic:reopen' });
  await handleContactEnquiry({ id: f.row.id, expectedVersion: 2, action: 'REVIEW', reasonRef: 'synthetic:periodic-review' });
  const row = await prisma.contactEnquiry.findUniqueOrThrow({ where: { id: f.row.id } });
  expect(row.lifecycleState).toBe('ACTIVE'); expect(row.closedAt).toBeNull();
  expect(row.nextReviewAt!.getTime() - row.reviewedAt!.getTime()).toBe(30 * 86400000);
  expect(await prisma.hrAuditEvent.count({ where: { entityId: row.id } })).toBe(3);
});

it('keeps hold release independently approved and rejects self-approval or obsolete decisions', async () => {
  const f = await fixture(); await as(f.people.legal);
  await handleContactEnquiry({ id: f.row.id, expectedVersion: 0, action: 'PLACE_HOLD', reasonRef: 'synthetic:legal-case' });
  await handleContactEnquiry({ id: f.row.id, expectedVersion: 1, action: 'PLACE_INVESTIGATION', reasonRef: 'synthetic:investigation-case' });
  const request = await requestContactDecision({ id: f.row.id, expectedVersion: 2, kind: 'HOLD_RELEASE', reasonRef: 'synthetic:release-evidence' });
  await expect(approveContactDecision(request.id, 'LEGAL')).rejects.toThrow('CONTACT_GOVERNANCE_DENIED');
  await as(f.people.secondLegal); await approveContactDecision(request.id, 'LEGAL');
  await as(f.people.approver); await approveContactDecision(request.id, 'INDEPENDENT');
  expect((await prisma.contactEnquiry.findUniqueOrThrow({ where: { id: f.row.id } })).legalHold).toBe(false);
  expect((await prisma.contactEnquiry.findUniqueOrThrow({ where: { id: f.row.id } })).investigation).toBe(true);
  await expect(approveContactDecision(request.id, 'INDEPENDENT')).rejects.toThrow('STALE_OR_NOT_FOUND');
  await as(f.people.legal);
  const investigation = await requestContactDecision({ id: f.row.id, expectedVersion: 3, kind: 'INVESTIGATION_RELEASE', reasonRef: 'synthetic:investigation-release' });
  await as(f.people.secondLegal); await approveContactDecision(investigation.id, 'LEGAL');
  await as(f.people.approver); await approveContactDecision(investigation.id, 'INDEPENDENT');
  expect((await prisma.contactEnquiry.findUniqueOrThrow({ where: { id: f.row.id } })).investigation).toBe(false);
});

it('requires a recorded professional review, distinct approval and a jurisdiction-specific policy', async () => {
  const f = await fixture(); await as(f.people.reviewer);
  await expect(reviewContactRetentionPolicy({ jurisdictionCode: 'NG', timezone: 'Africa/Lagos', version: 1, months: 12, anchor: 'PURPOSE_COMPLETION', legalBasisRef: 'synthetic:law', professionalVerificationRef: 'synthetic:professional', effectiveFrom: new Date() })).rejects.toThrow('NIGERIA_LEGAL_EXCEPTION_REQUIRED');
  await expect(reviewContactRetentionPolicy({ jurisdictionCode: 'NG-LAGOS', timezone: 'Africa/Lagos', version: 1, months: 12, anchor: 'PURPOSE_COMPLETION', legalBasisRef: 'synthetic:law', professionalVerificationRef: 'synthetic:professional', effectiveFrom: new Date() })).rejects.toThrow('NIGERIA_LEGAL_EXCEPTION_REQUIRED');
  await expect(prisma.contactRetentionPolicy.create({ data: { organizationId: f.org.id, jurisdictionCode: 'NG-LAGOS', version: 99, months: 12, anchor: 'PURPOSE_COMPLETION', legalBasisRef: 'synthetic:law', professionalVerificationRef: 'synthetic:professional', qualifiedReviewedById: f.people.reviewer, independentApprovedById: f.people.approver, approvedAt: new Date(), effectiveFrom: new Date() } })).rejects.toThrow('ContactRetentionPolicy_policy_check');
  await expect(approveContactRetentionPolicy('cm00000000000000000000000')).rejects.toThrow('CONTACT_GOVERNANCE_DENIED');
  const ng = await f.policy(); const gb = await f.policy('GB', 12);
  expect((await prisma.contactRetentionPolicy.findUniqueOrThrow({ where: { id: ng.id } })).months).toBe(6);
  expect((await prisma.contactRetentionPolicy.findUniqueOrThrow({ where: { id: gb.id } })).months).toBe(12);
});

it('defaults erasure off, preserves holds and unknown scope, redacts only expired synthetic payloads and prevents replay', async () => {
  const f = await fixture(), policy = await f.policy();
  const row = await f.create({ lifecycleState: 'CLOSED', closedAt: new Date('2025-01-02Z'), status: 'UNCERTAIN' });
  await as(f.people.operator);
  const erase = () => eraseContactPayload({ id: row.id, expectedVersion: 0, policyId: policy.id });
  await expect(erase()).rejects.toThrow('ACTIVATION_REQUIRED');
  vi.stubEnv('CONTACT_RETENTION_DELETE_ENABLED', 'true'); vi.stubEnv('CONTACT_RETENTION_ERASURE_APPROVAL_REFERENCE', 'synthetic:isolated-fixture-only');
  await prisma.contactEnquiry.update({ where: { id: row.id }, data: { legalHold: true } });
  await expect(erase()).rejects.toThrow('CONTACT_GOVERNANCE_DENIED');
  await prisma.contactEnquiry.update({ where: { id: row.id }, data: { legalHold: false, jurisdictionCode: null } });
  await expect(erase()).rejects.toThrow('CONTACT_GOVERNANCE_DENIED');
  await prisma.contactEnquiry.update({ where: { id: row.id }, data: { jurisdictionCode: 'NG' } });
  expect(await erase()).toMatchObject({ currentDatabasePayloadRedacted: true, allCopiesErased: false });
  const redacted = await prisma.contactEnquiry.findUniqueOrThrow({ where: { id: row.id } });
  expect([redacted.payloadEncrypted, redacted.recipient, redacted.contentHash]).toEqual(['', '', '']);
  expect(redacted.status).toBe('UNCERTAIN'); expect(redacted.lifecycleState).toBe('PURGED');
  const send = vi.fn();
  await expect(deliverContactEnquiry({ store: { create: data => prisma.contactEnquiry.create({ data }), findUnique: input => prisma.contactEnquiry.findUnique(input), update: input => prisma.contactEnquiry.update(input) }, seal: () => 'synthetic-sealed', send }, row.id, { fullName: 'Synthetic Sender', workEmail: 'synthetic@example.test', serviceNeed: 'Other', projectBudget: 'Not sure yet', message: 'An old intent must never send again.' }, 'inbox@example.test')).rejects.toThrow('CONTACT_REQUEST_CONFLICT');
  expect(send).not.toHaveBeenCalled();
  const audit = await prisma.hrAuditEvent.findFirstOrThrow({ where: { entityId: row.id, action: 'contact.payload.redacted' } });
  expect(JSON.stringify(audit.newValues)).not.toContain('synthetic@example.test');
});

it('requires three distinct actors for exceptional deletion and blocks stale approvals after reopening', async () => {
  const f = await fixture(), policy = await f.policy();
  await as(f.people.support);
  const request = await requestContactDecision({ id: f.row.id, expectedVersion: 0, kind: 'EXCEPTIONAL_DELETE', reasonRef: 'synthetic:exception-evidence' });
  await expect(approveContactDecision(request.id, 'LEGAL')).rejects.toThrow('CONTACT_GOVERNANCE_DENIED');
  await as(f.people.legal); await approveContactDecision(request.id, 'LEGAL');
  await expect(approveContactDecision(request.id, 'INDEPENDENT')).rejects.toThrow('CONTACT_GOVERNANCE_DENIED');
  await as(f.people.approver); await approveContactDecision(request.id, 'INDEPENDENT');
  await as(f.people.support); await handleContactEnquiry({ id: f.row.id, expectedVersion: 0, action: 'REVIEW', reasonRef: 'synthetic:changed-case' });
  vi.stubEnv('CONTACT_RETENTION_DELETE_ENABLED', 'true'); vi.stubEnv('CONTACT_RETENTION_ERASURE_APPROVAL_REFERENCE', 'synthetic:isolated-fixture-only');
  await as(f.people.operator);
  await expect(eraseContactPayload({ id: f.row.id, expectedVersion: 1, policyId: policy.id, exceptionalDecisionId: request.id })).rejects.toThrow('CONTACT_GOVERNANCE_DENIED');
  expect((await prisma.contactEnquiry.findUniqueOrThrow({ where: { id: f.row.id } })).payloadEncrypted).not.toBe('');
  const fresh = await f.create();
  await as(f.people.support);
  const approved = await requestContactDecision({ id: fresh.id, expectedVersion: 0, kind: 'EXCEPTIONAL_DELETE', reasonRef: 'synthetic:fresh-exception' });
  await as(f.people.legal); await approveContactDecision(approved.id, 'LEGAL');
  await as(f.people.approver); await approveContactDecision(approved.id, 'INDEPENDENT');
  await as(f.people.operator);
  expect(await eraseContactPayload({ id: fresh.id, expectedVersion: 0, policyId: policy.id, exceptionalDecisionId: approved.id })).toMatchObject({ currentDatabasePayloadRedacted: true, allCopiesErased: false });
  expect((await prisma.contactGovernanceRequest.findUniqueOrThrow({ where: { id: approved.id } })).status).toBe('EXECUTED');
});

it('rolls back lifecycle changes if the audit append fails', async () => {
  const f = await fixture(); await as(f.people.support);
  const name = `contact_audit_${crypto.randomBytes(8).toString('hex')}`;
  await prisma.$executeRawUnsafe(`CREATE FUNCTION "${name}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic governance audit fault'; END $$`);
  try {
    await prisma.$executeRawUnsafe(`CREATE TRIGGER "${name}" BEFORE INSERT ON "HrAuditEvent" FOR EACH ROW WHEN (NEW."entityId"='${f.row.id}' AND NEW.action='contact.close') EXECUTE FUNCTION "${name}"()`);
    await expect(handleContactEnquiry({ id: f.row.id, expectedVersion: 0, action: 'CLOSE', purposeCompleted: true, reasonRef: 'synthetic:fault' })).rejects.toThrow('synthetic governance audit fault');
    expect((await prisma.contactEnquiry.findUniqueOrThrow({ where: { id: f.row.id } })).lifecycleState).toBe('ACTIVE');
    expect((await prisma.contactEnquiry.findUniqueOrThrow({ where: { id: f.row.id } })).governanceVersion).toBe(0);
  } finally {
    await prisma.$executeRawUnsafe(`DROP TRIGGER "${name}" ON "HrAuditEvent"`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION "${name}"()`);
  }
});

it('detects a policy altered after its authenticated professional review', async () => {
  const f = await fixture(), policy = await f.policy();
  const row = await f.create({ lifecycleState: 'CLOSED', closedAt: new Date('2025-01-02Z') });
  await prisma.contactRetentionPolicy.update({ where: { id: policy.id }, data: { months: 5 } });
  vi.stubEnv('CONTACT_RETENTION_DELETE_ENABLED', 'true'); vi.stubEnv('CONTACT_RETENTION_ERASURE_APPROVAL_REFERENCE', 'synthetic:isolated-fixture-only');
  await as(f.people.operator);
  await expect(eraseContactPayload({ id: row.id, expectedVersion: 0, policyId: policy.id })).rejects.toThrow('CONTACT_POLICY_PROVENANCE_REQUIRED');
  expect((await prisma.contactEnquiry.findUniqueOrThrow({ where: { id: row.id } })).payloadEncrypted).not.toBe('');
});

it('rolls back payload redaction when the audit append fails', async () => {
  const f = await fixture(), policy = await f.policy();
  const row = await f.create({ lifecycleState: 'CLOSED', closedAt: new Date('2025-01-02Z') });
  await as(f.people.operator);
  vi.stubEnv('CONTACT_RETENTION_DELETE_ENABLED', 'true'); vi.stubEnv('CONTACT_RETENTION_ERASURE_APPROVAL_REFERENCE', 'synthetic:isolated-fixture-only');
  const name = `contact_erase_audit_${crypto.randomBytes(8).toString('hex')}`;
  await prisma.$executeRawUnsafe(`CREATE FUNCTION "${name}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic erasure audit fault'; END $$`);
  try {
    await prisma.$executeRawUnsafe(`CREATE TRIGGER "${name}" BEFORE INSERT ON "HrAuditEvent" FOR EACH ROW WHEN (NEW."entityId"='${row.id}' AND NEW.action='contact.payload.redacted') EXECUTE FUNCTION "${name}"()`);
    await expect(eraseContactPayload({ id: row.id, expectedVersion: 0, policyId: policy.id })).rejects.toThrow('synthetic erasure audit fault');
    const retained = await prisma.contactEnquiry.findUniqueOrThrow({ where: { id: row.id } });
    expect(retained.payloadEncrypted).toBe(row.payloadEncrypted); expect(retained.recipient).toBe(row.recipient); expect(retained.lifecycleState).toBe('CLOSED');
  } finally {
    await prisma.$executeRawUnsafe(`DROP TRIGGER "${name}" ON "HrAuditEvent"`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION "${name}"()`);
  }
});

