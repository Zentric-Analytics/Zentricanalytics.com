import crypto from "node:crypto";
import { Prisma, type HrRoleKey, type PrismaClient } from "@prisma/client";
import { appendHrAudit } from "@/lib/hr/audit";
import { enqueueHrEmail } from "@/lib/hr/notifications/outbox";
import { assertCertifiedJurisdictionPackage, payrollDigest } from "./unit9-domain";
import { assertOfficialPayrollCandidateCertified } from "./unit9-candidate-certification";
import { assertGovernedPayrollCalendarPeriod } from './calendar-governance';
import { assertFinalizationReady, calculateFrozenPayroll, certifyPayrollInput, type FrozenPayrollManifest, type PayrollInputCandidate } from "./unit9-engine";
import { approveSupportedPopulation, assertExceptionResolution, exceptionLogicalKey, partitionPayrollPopulation, type ComplianceReason, type PopulationMember } from "./unit9-limited-launch";
import { calculateFrozenPayroll2026_5, evaluateFrozenNg2026_5Eligibility, type Candidate2026_5Manifest } from "./unit9-engine-2026-5";
import { calculateFrozenPayroll2026_6, deriveFrozenNg2026_6Binding, type Candidate2026_6Manifest } from "./unit9-engine-2026-6";
import { calculateFrozenPayroll2026_7, deriveFrozenNg2026_7Binding, type Candidate2026_7Manifest } from "./unit9-engine-2026-7";
import { deriveNg2026_7ReliefAggregate, NG_2026_7_VERSION, requireSingleNg2026_7SalarySource } from "./nigeria-2026-7";
import { calculateFrozenPayroll2026_8, deriveFrozenNg2026_8Binding, type Candidate2026_8Manifest } from "./unit9-engine-2026-8";
import { NG_2026_8_VERSION } from "./nigeria-2026-8";

type Db = PrismaClient | Prisma.TransactionClient;
type Actor = { organizationId: string; userId: string; role: string };

export async function resolveNg2026_7AuthoritativeManifest<T extends Candidate2026_7Manifest | Candidate2026_8Manifest>(tx: Db, actor: Actor, run: { id?: string; calendarPeriodId: string }, supplied: T, ytdCutoff = new Date()): Promise<T> {
  const period = await tx.hrPayrollCalendarPeriod.findFirstOrThrow({ where: { id: run.calendarPeriodId, organizationId: actor.organizationId } });
  const employee = await tx.hrEmployee.findFirstOrThrow({ where: { id: supplied.employeeId, organizationId: actor.organizationId }, select: { id: true } });
  if (employee.id !== supplied.incomeEvidence.employeeId || supplied.payrollPeriodId !== period.id) throw new Error("EMPLOYMENT_INCOME_BINDING_IDENTITY_MISMATCH");
  const [relationship, assignment] = await Promise.all([
    tx.hrWorkRelationship.findFirst({ where: { id: supplied.workRelationshipId, organizationId: actor.organizationId, employeeId: supplied.employeeId } }),
    tx.hrEmployeeAssignment.findFirst({ where: { id: supplied.assignmentId, organizationId: actor.organizationId, employeeId: supplied.employeeId } }),
  ]);
  if (!relationship || !assignment) throw new Error("EMPLOYMENT_INCOME_BINDING_IDENTITY_MISMATCH");
  const salaries = await tx.hrSalaryRecord.findMany({ where: { organizationId: actor.organizationId, employeeId: supplied.employeeId, approvedAt: { not: null }, effectiveFrom: { lte: period.endsAt }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: period.startsAt } }] }, orderBy: [{ effectiveFrom: "asc" }, { id: "asc" }], take: 2 });
  const salary = requireSingleNg2026_7SalarySource(salaries);
  const annualization = await tx.hrPayrollAnnualizationRuleVersion.findFirst({ where: { organizationId: actor.organizationId, jurisdictionVersion: supplied.jurisdictionVersion, taxYear: period.taxYear, frequency: salary.payFrequency, certificationStatus: "CERTIFIED", effectiveFrom: { lte: period.endsAt }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: period.startsAt } }] }, orderBy: { version: "desc" } });
  if (!annualization) throw new Error("ANNUALIZATION_RULE_REQUIRED");
  const currentResultIds = run.id ? (await tx.hrPayrollAuthoritativeResult.findMany({ where: { organizationId: actor.organizationId, payrollRunId: run.id }, select: { id: true } })).map((result) => result.id) : [];
  const ytdEntries = await tx.hrPayrollYtdLedgerEntry.findMany({ where: { organizationId: actor.organizationId, employeeId: supplied.employeeId, taxYear: period.taxYear, effectiveAt: { lt: ytdCutoff }, payrollResultId: { notIn: currentResultIds }, accumulatorCode: { in: ["BONUS", "PAYE_DEDUCTED", "PAYE_REPAID"] } }, orderBy: [{ effectiveAt: "asc" }, { id: "asc" }] });
  const sum = (code: string) => ytdEntries.filter((entry) => entry.accumulatorCode === code).reduce((total, entry) => total.plus(entry.amount), new Prisma.Decimal(0));
  const prior = await tx.hrPayrollPriorEmployerYtdVersion.findFirst({ where: { organizationId: actor.organizationId, employeeId: supplied.employeeId, taxYear: period.taxYear }, orderBy: { version: "desc" } });
  const reliefCandidates = await tx.hrPayrollTaxReliefClaimVersion.findMany({ where: { organizationId: actor.organizationId, employeeId: supplied.employeeId, taxYear: period.taxYear, effectiveFrom: { lt: ytdCutoff } }, orderBy: [{ claimType: "asc" }, { version: "desc" }] });
  const deductionResolution = deriveNg2026_7ReliefAggregate(reliefCandidates);
  const salaryVersionHash = payrollDigest({ id: salary.id, amount: salary.amount.toFixed(2), currency: salary.currency, payFrequency: salary.payFrequency, effectiveFrom: salary.effectiveFrom.toISOString(), effectiveTo: salary.effectiveTo?.toISOString() ?? null, approvedAt: salary.approvedAt?.toISOString() ?? null });
  const sourceLedgerHash = payrollDigest(ytdEntries.map((entry) => ({ id: entry.id, code: entry.accumulatorCode, amount: entry.amount.toFixed(4), effectiveAt: entry.effectiveAt.toISOString(), payrollResultId: entry.payrollResultId })));
  return { ...supplied, authoritativeSources: {
    salary: { recordId: salary.id, versionHash: salaryVersionHash, monthlyAmount: salary.amount, currency: salary.currency, payFrequency: salary.payFrequency, effectiveFrom: salary.effectiveFrom.toISOString(), effectiveTo: salary.effectiveTo?.toISOString() },
    annualization: { ruleId: annualization.id, ruleVersion: annualization.version, frequency: annualization.frequency, periodsInTaxYear: annualization.periodsInTaxYear, method: annualization.method, taxYear: annualization.taxYear, certificationStatus: annualization.certificationStatus },
    ytd: { sourceLedgerHash, cutoff: ytdCutoff.toISOString(), priorBonusYtd: sum("BONUS"), payeDeducted: sum("PAYE_DEDUCTED"), payeRepaid: sum("PAYE_REPAID"), entryIds: ytdEntries.map((entry) => entry.id) },
    priorEmployer: prior ? { state: prior.handling === "EVIDENCED" ? "VERIFIED" : "UNKNOWN", recordId: prior.id, recordVersion: prior.version, income: prior.gross ?? 0, paye: prior.payeDeducted ?? 0, payeRepaid: prior.payeRepaid ?? 0, evidenceReference: prior.evidenceReference } : { state: "NONE", income: 0, paye: 0, payeRepaid: 0 },
    deductions: { amount: deductionResolution.amount, sourceType: deductionResolution.sourceType, sourceRecordIds: deductionResolution.sourceRecordIds, sourceVersions: deductionResolution.sourceVersions, evidenceReferences: deductionResolution.evidenceReferences, aggregateHash: deductionResolution.aggregateHash },
  } } as T;
}

export async function createComplianceException(db: PrismaClient, actor: Actor, input: { employeeId: string; payGroupId: string; payrollPeriodId: string; payrollRunId: string; calculationAttemptId: string; jurisdictionCode: string; rtaCode: string; blockerCode: ComplianceReason; blockerCategory: string; affectedInput?: string; sourceRequirement: string }) {
  return db.$transaction(async (tx) => {
    const run = await tx.hrPayrollAuthoritativeRun.findFirstOrThrow({ where: { id: input.payrollRunId, organizationId: actor.organizationId, payGroupId: input.payGroupId, calendarPeriodId: input.payrollPeriodId } });
    const logicalKey = exceptionLogicalKey({ organizationId: actor.organizationId, payrollRunId: run.id, employeeId: input.employeeId, calculationAttemptId: input.calculationAttemptId, blockerCode: input.blockerCode, affectedInput: input.affectedInput });
    const correlationId = crypto.randomUUID();
    const exception = await tx.hrPayrollComplianceException.upsert({
      where: { organizationId_logicalKey: { organizationId: actor.organizationId, logicalKey } },
      create: { organizationId: actor.organizationId, employeeId: input.employeeId, payGroupId: input.payGroupId, payrollPeriodId: input.payrollPeriodId, payrollRunId: run.id, calculationAttemptId: input.calculationAttemptId, jurisdictionCode: input.jurisdictionCode, rtaCode: input.rtaCode, blockerCode: input.blockerCode, blockerCategory: input.blockerCategory, affectedInput: input.affectedInput, candidateVersion: "NG-CANDIDATE-2026.5", sourceRequirement: input.sourceRequirement, logicalKey, correlationId },
      update: {},
    });
    if (exception.correlationId === correlationId) {
      await tx.hrPayrollComplianceExceptionEvent.create({ data: { organizationId: actor.organizationId, complianceExceptionId: exception.id, toStatus: "OPEN", actorUserId: actor.userId, evidence: { blockerCode: input.blockerCode, sourceRequirement: input.sourceRequirement }, correlationId: crypto.randomUUID() } });
      await appendHrAudit(tx, { organizationId: actor.organizationId, actorUserId: actor.userId, actorRole: actor.role, entityType: "HrPayrollComplianceException", entityId: exception.id, action: "unit9.compliance_exception.opened", correlationId: exception.correlationId });
    }
    return exception;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function persistPopulationPartition(db: PrismaClient, actor: Actor, input: { payrollRunId: string; calculationAttemptId: string; members: PopulationMember[] }) {
  const partition = partitionPayrollPopulation(input.members);
  return db.hrPayrollPopulationPartition.upsert({ where: { organizationId_payrollRunId_calculationAttemptId: { organizationId: actor.organizationId, payrollRunId: input.payrollRunId, calculationAttemptId: input.calculationAttemptId } }, create: { organizationId: actor.organizationId, payrollRunId: input.payrollRunId, calculationAttemptId: input.calculationAttemptId, originalPopulationCount: partition.originalPopulationCount, readyCount: partition.readyCount, heldCount: partition.heldCount, readyEmployeeIds: partition.readyEmployeeIds, heldPopulation: partition.held, minimumWageDecisionHashes: partition.minimumWageDecisionHashes, employmentIncomeBindingHashes: partition.employmentIncomeBindingHashes, partitionHash: partition.partitionHash, preparedById: actor.userId, correlationId: crypto.randomUUID() }, update: {} });
}

export async function approvePopulationPartition(db: PrismaClient, actor: Actor, partitionId: string, input: { decision: string; reason: string; expectedPartitionHash: string; expectedResolutionPath: string }) {
  return db.$transaction(async (tx) => {
    const partition = await tx.hrPayrollPopulationPartition.findFirstOrThrow({ where: { id: partitionId, organizationId: actor.organizationId } });
    const approval = approveSupportedPopulation({ actorUserId: actor.userId, preparedById: partition.preparedById, decision: input.decision, reason: input.reason, partitionHash: partition.partitionHash, expectedPartitionHash: input.expectedPartitionHash });
    if (partition.approvedAt) return { partition, idempotent: true };
    const updated = await tx.hrPayrollPopulationPartition.update({ where: { id: partition.id }, data: { decision: input.decision, reason: input.reason, approvedById: actor.userId, approvedAt: new Date(), expectedResolutionPath: input.expectedResolutionPath } });
    await appendHrAudit(tx, { organizationId: actor.organizationId, actorUserId: actor.userId, actorRole: actor.role, entityType: "HrPayrollPopulationPartition", entityId: updated.id, action: "unit9.population_partition.approved", newValues: { decision: input.decision, partitionHash: partition.partitionHash, expectedResolutionPath: input.expectedResolutionPath }, correlationId: updated.correlationId });
    return { partition: updated, approval, idempotent: false };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function resolveComplianceException(db: PrismaClient, actor: Actor, exceptionId: string, input: { authorityEvidenceId: string; approvedRuleVersion: string; recalculationAttemptId: string; resolutionType: string }) {
  assertExceptionResolution({ status: "RESOLVED", ...input });
  return db.$transaction(async (tx) => {
    const current = await tx.hrPayrollComplianceException.findFirstOrThrow({ where: { id: exceptionId, organizationId: actor.organizationId } });
    if (current.status === "RESOLVED") return current;
    const resolvedAt = new Date();
    const claim = await tx.hrPayrollComplianceException.updateMany({ where: { id: current.id, organizationId: actor.organizationId, status: { not: "RESOLVED" } }, data: { status: "RESOLVED", resolutionType: input.resolutionType, authorityEvidenceId: input.authorityEvidenceId, approvedRuleVersion: input.approvedRuleVersion, recalculationAttemptId: input.recalculationAttemptId, resolvedAt } });
    if (claim.count === 0) return tx.hrPayrollComplianceException.findFirstOrThrow({ where: { id: current.id, organizationId: actor.organizationId } });
    const updated = await tx.hrPayrollComplianceException.findFirstOrThrow({ where: { id: current.id, organizationId: actor.organizationId } });
    await tx.hrPayrollComplianceExceptionEvent.create({ data: { organizationId: actor.organizationId, complianceExceptionId: current.id, fromStatus: current.status, toStatus: "RESOLVED", actorUserId: actor.userId, evidence: input, correlationId: crypto.randomUUID() } });
    await appendHrAudit(tx, { organizationId: actor.organizationId, actorUserId: actor.userId, actorRole: actor.role, entityType: "HrPayrollComplianceException", entityId: current.id, action: "unit9.compliance_exception.resolved", previousValues: { status: current.status }, newValues: { status: "RESOLVED", recalculationAttemptId: input.recalculationAttemptId }, correlationId: current.correlationId });
    return updated;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

async function notifyPayrollRoles(tx: Prisma.TransactionClient, input: { organizationId: string; roleKeys: HrRoleKey[]; template: "hr-payroll-review-ready" | "hr-payroll-approval-ready" | "hr-payroll-approved"; subject: string; runId: string; idempotencyStage: string }) {
  const recipients = await tx.hrUser.findMany({ where: { organizationId: input.organizationId, status: "ACTIVE", deletedAt: null, roles: { some: { revokedAt: null, role: { key: { in: input.roleKeys } } } } }, select: { id: true, email: true } });
  for (const recipient of recipients) await enqueueHrEmail(tx, { organizationId: input.organizationId, recipient: recipient.email, template: input.template, subject: input.subject, payload: { href: `/hr/admin/payroll/unit9/${input.runId}`, payrollRunId: input.runId }, idempotencyKey: `unit9:${input.idempotencyStage}:${input.runId}:${recipient.id}` });
  return recipients.length;
}

export async function listUnit9Runs(db: Db, actor: Actor) {
  return db.hrPayrollAuthoritativeRun.findMany({ where: { organizationId: actor.organizationId }, orderBy: { createdAt: "desc" }, take: 100 });
}

export async function createUnit9Run(db: PrismaClient, actor: Actor, input: { payGroupId: string; calendarPeriodId: string; jurisdictionVersionId: string; kind?: "REGULAR" | "OFF_CYCLE" | "EMERGENCY" | "CORRECTION"; sequence?: number; idempotencyKey: string }) {
  return db.$transaction(async (tx) => {
    const [payGroup, period, jurisdiction] = await Promise.all([
      tx.hrPayrollPayGroup.findFirst({ where: { id: input.payGroupId, organizationId: actor.organizationId, status: "ACTIVE" } }),
      tx.hrPayrollCalendarPeriod.findFirst({ where: { id: input.calendarPeriodId, organizationId: actor.organizationId, payGroupId: input.payGroupId } }),
      tx.hrPayrollJurisdictionVersion.findFirst({ where: { id: input.jurisdictionVersionId, organizationId: actor.organizationId } }),
    ]);
    if (!payGroup || !period || !jurisdiction || jurisdiction.jurisdictionId !== payGroup.jurisdictionId) throw new Error("Payroll run references are invalid or outside the tenant.");
    if (payGroup.frequency === 'MONTHLY') await assertGovernedPayrollCalendarPeriod(tx, actor.organizationId, period);
    const correlationId = crypto.randomUUID();
    const run = await tx.hrPayrollAuthoritativeRun.create({ data: { organizationId: actor.organizationId, payGroupId: payGroup.id, calendarPeriodId: period.id, jurisdictionVersionId: jurisdiction.id, kind: input.kind ?? "REGULAR", sequence: input.sequence ?? 1, idempotencyKey: input.idempotencyKey, correlationId, createdById: actor.userId } });
    await appendHrAudit(tx, { organizationId: actor.organizationId, actorUserId: actor.userId, actorRole: actor.role, entityType: "HrPayrollAuthoritativeRun", entityId: run.id, action: "unit9.payroll_run.created", correlationId });
    return run;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function certifyUnit9Population(db: PrismaClient, actor: Actor, runId: string, candidates: PayrollInputCandidate[]) {
  return db.$transaction(async (tx) => {
    const run = await tx.hrPayrollAuthoritativeRun.findFirst({ where: { id: runId, organizationId: actor.organizationId } });
    if (!run || !["DRAFT", "CERTIFYING", "BLOCKED"].includes(run.status)) throw new Error("Payroll run is not eligible for certification.");
    const results = candidates.map((candidate) => ({ candidate, result: certifyPayrollInput(candidate) }));
    for (const { candidate, result } of results) for (const issue of result.findings) {
      await tx.hrPayrollCertificationIssue.upsert({
        where: { payrollRunId_employeeId_code_sourceId: { payrollRunId: run.id, employeeId: candidate.employeeId, code: issue.code, sourceId: "CERTIFICATION" } },
        create: { organizationId: actor.organizationId, payrollRunId: run.id, employeeId: candidate.employeeId, code: issue.code, severity: issue.severity, sourceType: "CERTIFICATION", sourceId: "CERTIFICATION", message: issue.message, correlationId: crypto.randomUUID() },
        update: { severity: issue.severity, message: issue.message },
      });
    }
    const runBlocked = results.some(({ result }) => result.runBlocked);
    await tx.hrPayrollAuthoritativeRun.update({ where: { id: run.id }, data: { status: runBlocked ? "BLOCKED" : "CERTIFIED" } });
    await appendHrAudit(tx, { organizationId: actor.organizationId, actorUserId: actor.userId, actorRole: actor.role, entityType: "HrPayrollAuthoritativeRun", entityId: run.id, action: "unit9.certification.completed", newValues: { population: candidates.length, runBlocked }, correlationId: run.correlationId });
    return { runBlocked, employeeBlocked: results.filter(({ result }) => result.employeeBlocked).map(({ candidate }) => candidate.employeeId), results };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function freezeUnit9InputsTx(tx: Prisma.TransactionClient, actor: Actor, runId: string, snapshots: Array<{ candidate: PayrollInputCandidate; sourceManifest: Prisma.InputJsonValue }>, frozenAt = new Date()) {
    const run = await tx.hrPayrollAuthoritativeRun.findFirst({ where: { id: runId, organizationId: actor.organizationId, status: "CERTIFIED" } });
    if (!run) throw new Error("Only a certified tenant payroll run may freeze inputs.");
    for (const snapshot of snapshots) {
      const certification = certifyPayrollInput(snapshot.candidate);
      if (certification.runBlocked || certification.employeeBlocked) continue;
      const suppliedManifest = snapshot.sourceManifest as unknown as FrozenPayrollManifest;
      const resolvedManifest = suppliedManifest.jurisdictionVersion === NG_2026_8_VERSION ? await resolveNg2026_7AuthoritativeManifest(tx, actor, run, snapshot.sourceManifest as unknown as Candidate2026_8Manifest, frozenAt) : suppliedManifest.jurisdictionVersion === NG_2026_7_VERSION ? await resolveNg2026_7AuthoritativeManifest(tx, actor, run, snapshot.sourceManifest as unknown as Candidate2026_7Manifest, frozenAt) : snapshot.sourceManifest as unknown as Candidate2026_7Manifest;
      const manifest = resolvedManifest as unknown as FrozenPayrollManifest;
      const legacyDecision = manifest.jurisdictionVersion === "NG-CANDIDATE-2026.5" ? evaluateFrozenNg2026_5Eligibility(resolvedManifest as unknown as Candidate2026_5Manifest) : null;
      const incomeBinding = manifest.jurisdictionVersion === NG_2026_8_VERSION ? deriveFrozenNg2026_8Binding(resolvedManifest as unknown as Candidate2026_8Manifest) : manifest.jurisdictionVersion === "NG-CANDIDATE-2026.7" ? deriveFrozenNg2026_7Binding(resolvedManifest as unknown as Candidate2026_7Manifest) : manifest.jurisdictionVersion === "NG-CANDIDATE-2026.6" ? deriveFrozenNg2026_6Binding(resolvedManifest as unknown as Candidate2026_6Manifest) : null;
      const minimumWageDecision = incomeBinding?.decision ?? legacyDecision;
      const frozenJson = resolvedManifest as unknown as Prisma.InputJsonValue;
      const minimumWageEvidence = manifest.jurisdictionVersion === NG_2026_8_VERSION || manifest.jurisdictionVersion === "NG-CANDIDATE-2026.7" ? resolvedManifest.incomeEvidence : manifest.jurisdictionVersion === "NG-CANDIDATE-2026.6" ? (resolvedManifest as unknown as Candidate2026_6Manifest).incomeEvidence : (resolvedManifest as unknown as Candidate2026_5Manifest).minimumWageEvidence;
      await tx.hrPayrollInputSnapshot.create({ data: { organizationId: actor.organizationId, payrollRunId: run.id, employeeId: snapshot.candidate.employeeId, personId: snapshot.candidate.personId!, workRelationshipId: snapshot.candidate.workRelationshipId!, assignmentId: snapshot.candidate.assignmentId!, sourceManifest: frozenJson, inputHash: payrollDigest(frozenJson), minimumWageEvidence: minimumWageDecision ? minimumWageEvidence as unknown as Prisma.InputJsonValue : undefined, minimumWageDecisionHash: minimumWageDecision?.decisionHash, minimumWageClassification: minimumWageDecision?.classification, employmentIncomeBinding: incomeBinding as unknown as Prisma.InputJsonValue | undefined, employmentIncomeBindingHash: incomeBinding?.employmentIncomeBindingHash, certificationStatus: "CERTIFIED", frozenAt, correlationId: crypto.randomUUID() } });
    }
    const count = await tx.hrPayrollInputSnapshot.count({ where: { organizationId: actor.organizationId, payrollRunId: run.id } });
    if (!count) throw new Error("Payroll cannot freeze without at least one certified employee snapshot.");
    await tx.hrPayrollAuthoritativeRun.update({ where: { id: run.id }, data: { status: "FROZEN", frozenAt } });
    await appendHrAudit(tx, { organizationId: actor.organizationId, actorUserId: actor.userId, actorRole: actor.role, entityType: "HrPayrollAuthoritativeRun", entityId: run.id, action: "unit9.inputs.frozen", newValues: { snapshotCount: count, frozenAt: frozenAt.toISOString() }, correlationId: run.correlationId });
    return { runId: run.id, frozenAt, snapshotCount: count };
}

export async function freezeUnit9Inputs(db: PrismaClient, actor: Actor, runId: string, snapshots: Array<{ candidate: PayrollInputCandidate; sourceManifest: Prisma.InputJsonValue }>) {
  return db.$transaction((tx) => freezeUnit9InputsTx(tx, actor, runId, snapshots, new Date()), { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function assertUnit9CalculationBindingsTx(tx: Prisma.TransactionClient, actor: Actor, runId: string) {
  const run = await tx.hrPayrollAuthoritativeRun.findFirst({ where: { id: runId, organizationId: actor.organizationId } });
  if (!run || !["FROZEN", "CALCULATING", "CALCULATED", "RECONCILED"].includes(run.status)) throw new Error("Payroll run is not eligible for calculation.");
  const snapshots = await tx.hrPayrollInputSnapshot.findMany({ where: { organizationId: actor.organizationId, payrollRunId: run.id, certificationStatus: "CERTIFIED" }, orderBy: { employeeId: "asc" } });
  if (!snapshots.length) throw new Error("Calculation requires frozen certified snapshots.");
  const governed = snapshots.some((snapshot) => ["NG-CANDIDATE-2026.5", "NG-CANDIDATE-2026.6", "NG-CANDIDATE-2026.7", NG_2026_8_VERSION].includes((snapshot.sourceManifest as { jurisdictionVersion?: string }).jurisdictionVersion ?? ""));
  const partition = governed ? await tx.hrPayrollPopulationPartition.findFirst({ where: { organizationId: actor.organizationId, payrollRunId: run.id, approvedAt: { not: null } }, orderBy: { approvedAt: "desc" } }) : null;
  if (governed && !partition) throw new Error("APPROVED_MINIMUM_WAGE_PARTITION_REQUIRED");
  const decisionHashes = new Map<string, string | null>(((partition?.minimumWageDecisionHashes as Array<{ employeeId: string; decisionHash: string | null }> | null) ?? []).map((item) => [item.employeeId, item.decisionHash]));
  const bindingHashes = new Map<string, string | null>(((partition?.employmentIncomeBindingHashes as Array<{ employeeId: string; bindingHash: string | null }> | null) ?? []).map((item) => [item.employeeId, item.bindingHash]));
  for (const snapshot of snapshots) {
    const version = (snapshot.sourceManifest as { jurisdictionVersion?: string }).jurisdictionVersion;
    if (version === "NG-CANDIDATE-2026.5" && decisionHashes.get(snapshot.employeeId) !== snapshot.minimumWageDecisionHash) throw new Error("STALE_MINIMUM_WAGE_DECISION");
    if (["NG-CANDIDATE-2026.6", "NG-CANDIDATE-2026.7", NG_2026_8_VERSION].includes(version ?? "") && (decisionHashes.get(snapshot.employeeId) !== snapshot.minimumWageDecisionHash || bindingHashes.get(snapshot.employeeId) !== snapshot.employmentIncomeBindingHash)) throw new Error("STALE_EMPLOYMENT_INCOME_BINDING");
  }
  return { run, snapshots, approvedPartition: partition, approvedDecisionHashes: decisionHashes, approvedBindingHashes: bindingHashes };
}

export async function calculateUnit9Run(db: PrismaClient, actor: Actor, runId: string, input: { reason?: string; idempotencyKey: string }) {
  const attempt = await db.$transaction(async (tx) => {
    const run = await tx.hrPayrollAuthoritativeRun.findFirst({ where: { id: runId, organizationId: actor.organizationId } });
    if (!run || !["FROZEN", "CALCULATED", "RECONCILED"].includes(run.status)) throw new Error("Payroll run is not eligible for calculation.");
    const previousAttempts = await tx.hrPayrollCalculationAttempt.count({ where: { organizationId: actor.organizationId, payrollRunId: run.id } });
    if (previousAttempts > 0 && !input.reason?.trim()) throw new Error("Recalculation requires an explicit reason.");
    const existing = await tx.hrPayrollCalculationAttempt.findFirst({ where: { organizationId: actor.organizationId, payrollRunId: run.id, claimTokenHash: payrollDigest(input.idempotencyKey) } });
    if (existing) return existing;
    const snapshots = await tx.hrPayrollInputSnapshot.findMany({ where: { organizationId: actor.organizationId, payrollRunId: run.id, certificationStatus: "CERTIFIED" }, orderBy: { employeeId: "asc" } });
    if (!snapshots.length) throw new Error("Calculation requires frozen certified snapshots.");
    const created = await tx.hrPayrollCalculationAttempt.create({ data: { organizationId: actor.organizationId, payrollRunId: run.id, attemptNumber: previousAttempts + 1, inputSetHash: payrollDigest(snapshots.map((snapshot) => snapshot.inputHash)), ruleSetHash: payrollDigest([run.jurisdictionVersionId]), engineVersion: "unit9-1", manifest: { reason: input.reason ?? "INITIAL_CALCULATION", snapshotIds: snapshots.map((snapshot) => snapshot.id) }, status: "RUNNING", claimTokenHash: payrollDigest(input.idempotencyKey), correlationId: crypto.randomUUID() } });
    await tx.hrPayrollAuthoritativeRun.update({ where: { id: run.id }, data: { status: "CALCULATING", calculatedById: actor.userId } });
    return created;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  if (attempt.status === "COMPLETED") return { attemptId: attempt.id, idempotent: true };
  try {
    return await db.$transaction(async (tx) => {
      const { run, snapshots } = await assertUnit9CalculationBindingsTx(tx, actor, runId);
      if (run.status !== "CALCULATING") throw new Error("Calculation claim is no longer active.");
      const computed: Array<{ snapshot: typeof snapshots[number]; value: ReturnType<typeof calculateFrozenPayroll> | ReturnType<typeof calculateFrozenPayroll2026_5> | ReturnType<typeof calculateFrozenPayroll2026_6> | ReturnType<typeof calculateFrozenPayroll2026_7> | ReturnType<typeof calculateFrozenPayroll2026_8> }> = [];
      for (const snapshot of snapshots) {
        const manifest = snapshot.sourceManifest as unknown as FrozenPayrollManifest;
        const earningDefinitions = manifest.earnings.map((line) => line.ruleVersionReference);
        const deductionDefinitions = (manifest.deductions ?? []).map((line) => line.definitionVersion);
        const contributionDefinitions = (manifest.employerContributions ?? []).map((line) => line.definitionVersion);
        const [earningCount, deductionCount, contributionCount] = await Promise.all([
          tx.hrPayrollEarningDefinition.count({ where: { organizationId: actor.organizationId, jurisdictionVersionId: run.jurisdictionVersionId, id: { in: earningDefinitions } } }),
          tx.hrPayrollDeductionDefinition.count({ where: { organizationId: actor.organizationId, jurisdictionVersionId: run.jurisdictionVersionId, id: { in: deductionDefinitions } } }),
          tx.hrPayrollEmployerContributionDefinition.count({ where: { organizationId: actor.organizationId, jurisdictionVersionId: run.jurisdictionVersionId, id: { in: contributionDefinitions } } }),
        ]);
        if (earningCount !== new Set(earningDefinitions).size || deductionCount !== new Set(deductionDefinitions).size || contributionCount !== new Set(contributionDefinitions).size) throw new Error("Frozen payroll references an unknown or cross-tenant rule definition.");
        for (const adjustment of manifest.adjustments ?? []) {
          const approved = await tx.hrPayrollManualAdjustment.findFirst({ where: { id: adjustment.sourceId, organizationId: actor.organizationId, payrollRunId: run.id, employeeId: snapshot.employeeId, status: "APPROVED", createdById: adjustment.createdById, approvedById: adjustment.approvedById, amount: adjustment.amount } });
          if (!approved) throw new Error("Frozen payroll references an unapproved or cross-tenant manual adjustment.");
        }
        const value = manifest.jurisdictionVersion === NG_2026_8_VERSION
          ? calculateFrozenPayroll2026_8(snapshot.sourceManifest as unknown as Candidate2026_8Manifest, snapshot.inputHash)
          : manifest.jurisdictionVersion === "NG-CANDIDATE-2026.7"
          ? calculateFrozenPayroll2026_7(snapshot.sourceManifest as unknown as Candidate2026_7Manifest, snapshot.inputHash)
          : manifest.jurisdictionVersion === "NG-CANDIDATE-2026.6"
          ? calculateFrozenPayroll2026_6(snapshot.sourceManifest as unknown as Candidate2026_6Manifest, snapshot.inputHash)
          : manifest.jurisdictionVersion === "NG-CANDIDATE-2026.5"
          ? calculateFrozenPayroll2026_5(snapshot.sourceManifest as unknown as Candidate2026_5Manifest, snapshot.inputHash)
          : calculateFrozenPayroll(manifest, snapshot.inputHash);
        computed.push({ snapshot, value });
      }
      await tx.hrPayrollAuthoritativeResult.updateMany({ where: { organizationId: actor.organizationId, payrollRunId: run.id, authoritativeAt: { not: null } }, data: { authoritativeAt: null } });
      for (const { snapshot, value } of computed) {
        const result = await tx.hrPayrollAuthoritativeResult.create({ data: { organizationId: actor.organizationId, payrollRunId: run.id, calculationAttemptId: attempt.id, inputSnapshotId: snapshot.id, employeeId: snapshot.employeeId, currency: (snapshot.sourceManifest as { currency?: string }).currency ?? "NGN", grossEarnings: value.gross, taxableIncome: value.taxableIncome, paye: value.paye.currentPaye, employeeDeductions: value.employeeDeductions, employerContributions: value.employerContributions, adjustments: value.adjustments, netPay: value.output.net, outputHash: value.hash, minimumWageDecisionHash: "minimumWageDecision" in value ? value.minimumWageDecision.decisionHash : undefined, minimumWageClassification: "minimumWageDecision" in value ? value.minimumWageDecision.classification : undefined, employmentIncomeBindingHash: "employmentIncomeBinding" in value ? value.employmentIncomeBinding.employmentIncomeBindingHash : undefined, authoritativeAt: new Date(), correlationId: crypto.randomUUID() } });
        const details = new Map<string, { source?: string; rule: string; explanation: Prisma.InputJsonValue }>();
        value.earnings.forEach((line) => details.set(`EARNING:${line.code}`, { source: `${line.sourceType}:${line.sourceId}`, rule: line.ruleVersionReference, explanation: line.explanation }));
        value.deductions.forEach((line) => details.set(`EMPLOYEE_DEDUCTION:${line.code}`, { source: line.sourceId, rule: line.definitionVersion, explanation: line.explanation }));
        value.contributions.forEach((line) => details.set(`EMPLOYER_CONTRIBUTION:${line.code}`, { source: line.sourceId, rule: line.definitionVersion, explanation: line.explanation }));
        await tx.hrPayrollResultLine.createMany({ data: value.manifest.lines.map((line, sequence) => { const detail = details.get(`${line.category}:${line.code}`); return { organizationId: actor.organizationId, payrollResultId: result.id, code: line.code, category: line.category, amount: line.amount, taxableBaseCode: line.category === "TAXABLE_BASE" ? line.code : undefined, sourceReference: detail?.source, ruleVersionReference: detail?.rule ?? value.paye.ruleVersion, explanation: detail?.explanation ?? ({ calculationHash: value.hash, payeTrace: line.category === "PAYE" ? value.paye.trace : undefined } as Prisma.InputJsonValue), sequence }; }) });
        await tx.hrPayrollReconciliation.create({ data: { organizationId: actor.organizationId, payrollRunId: run.id, payrollResultId: result.id, scope: "EMPLOYEE", gross: value.gross, taxableIncome: value.taxableIncome, paye: value.paye.currentPaye, employeeDeductions: value.employeeDeductions, employerContributions: value.employerContributions, adjustments: value.adjustments, netPay: value.output.net, balanced: true, evidenceHash: payrollDigest(value.output), correlationId: crypto.randomUUID() } });
        for (const risk of value.risks) await tx.hrPayrollRiskFinding.create({ data: { organizationId: actor.organizationId, payrollRunId: run.id, payrollResultId: result.id, ruleCode: risk.code, ruleVersion: "unit9-risk-1", severity: risk.severity, explanation: risk.explanation, context: { outputHash: value.hash }, correlationId: crypto.randomUUID() } });
      }
      const totals = computed.reduce((sum, item) => ({ gross: sum.gross.plus(item.value.gross), taxable: sum.taxable.plus(item.value.taxableIncome), paye: sum.paye.plus(item.value.paye.currentPaye), deductions: sum.deductions.plus(item.value.employeeDeductions), contributions: sum.contributions.plus(item.value.employerContributions), adjustments: sum.adjustments.plus(item.value.adjustments), net: sum.net.plus(item.value.output.net) }), { gross: new Prisma.Decimal(0), taxable: new Prisma.Decimal(0), paye: new Prisma.Decimal(0), deductions: new Prisma.Decimal(0), contributions: new Prisma.Decimal(0), adjustments: new Prisma.Decimal(0), net: new Prisma.Decimal(0) });
      const priorRunReconciliation = await tx.hrPayrollReconciliation.findFirst({ where: { organizationId: actor.organizationId, payrollRunId: run.id, scope: "RUN", payrollResultId: null } });
      const runEvidence = { population: computed.length, ...Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, value.toFixed(4)])) };
      const reconciliationData = { populationCount: computed.length, gross: totals.gross, taxableIncome: totals.taxable, paye: totals.paye, employeeDeductions: totals.deductions, employerContributions: totals.contributions, adjustments: totals.adjustments, netPay: totals.net, balanced: true, evidenceHash: payrollDigest(runEvidence) };
      if (priorRunReconciliation) await tx.hrPayrollReconciliation.update({ where: { id: priorRunReconciliation.id }, data: reconciliationData });
      else await tx.hrPayrollReconciliation.create({ data: { organizationId: actor.organizationId, payrollRunId: run.id, scope: "RUN", ...reconciliationData, correlationId: crypto.randomUUID() } });
      const outputHash = payrollDigest(computed.map(({ snapshot, value }) => ({ employeeId: snapshot.employeeId, outputHash: value.hash })));
      await tx.hrPayrollCalculationAttempt.update({ where: { id: attempt.id }, data: { status: "COMPLETED", completedAt: new Date(), outputHash } });
      await tx.hrPayrollAuthoritativeRun.update({ where: { id: run.id }, data: { status: "RECONCILED", reconciledById: actor.userId } });
      await notifyPayrollRoles(tx, { organizationId: actor.organizationId, roleKeys: ["PAYROLL_ADMIN", "PAYROLL_PROCESSOR"], template: "hr-payroll-review-ready", subject: "Payroll ready for review", runId: run.id, idempotencyStage: `review-ready:${attempt.id}` });
      await notifyPayrollRoles(tx, { organizationId: actor.organizationId, roleKeys: ["PAYROLL_APPROVER"], template: "hr-payroll-approval-ready", subject: "Payroll ready for approval", runId: run.id, idempotencyStage: `approval-ready:${attempt.id}` });
      await appendHrAudit(tx, { organizationId: actor.organizationId, actorUserId: actor.userId, actorRole: actor.role, entityType: "HrPayrollCalculationAttempt", entityId: attempt.id, action: "unit9.calculation.completed", reason: input.reason, newValues: { population: computed.length, outputHash }, correlationId: attempt.correlationId });
      return { attemptId: attempt.id, population: computed.length, outputHash, idempotent: false };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    await db.hrPayrollCalculationAttempt.update({ where: { id: attempt.id }, data: { status: "FAILED", completedAt: new Date(), safeError: error instanceof Error ? error.message.slice(0, 500) : "Calculation failed." } });
    await db.hrPayrollAuthoritativeRun.updateMany({ where: { id: runId, organizationId: actor.organizationId, status: "CALCULATING" }, data: { status: "FROZEN" } });
    throw error;
  }
}

export async function decideUnit9Run(db: PrismaClient, actor: Actor, runId: string, input: { decision: "APPROVED" | "REJECTED"; reason: string }) {
  return db.$transaction(async (tx) => {
    const run = await tx.hrPayrollAuthoritativeRun.findFirst({ where: { id: runId, organizationId: actor.organizationId, status: "RECONCILED" } });
    if (!run) throw new Error("Only a reconciled tenant payroll run may be decided.");
    if (run.createdById === actor.userId || run.calculatedById === actor.userId || run.reconciledById === actor.userId) throw new Error("Payroll maker/checker separation prohibits self-approval.");
    const blockers = await tx.hrPayrollRiskFinding.count({ where: { organizationId: actor.organizationId, payrollRunId: run.id, severity: "BLOCKER", status: "OPEN" } });
    if (input.decision === "APPROVED" && blockers) throw new Error("Open blocker risks prohibit payroll approval.");
    const inputHash = payrollDigest(await tx.hrPayrollAuthoritativeResult.findMany({ where: { organizationId: actor.organizationId, payrollRunId: run.id, authoritativeAt: { not: null } }, select: { employeeId: true, outputHash: true }, orderBy: { employeeId: "asc" } }));
    const approval = await tx.hrPayrollRunApproval.create({ data: { organizationId: actor.organizationId, payrollRunId: run.id, actorUserId: actor.userId, actorRole: actor.role, decision: input.decision, reason: input.reason, inputHash, correlationId: crypto.randomUUID() } });
    await tx.hrPayrollAuthoritativeRun.update({ where: { id: run.id }, data: input.decision === "APPROVED" ? { status: "APPROVED", approvedAt: new Date(), approvedById: actor.userId } : { status: "BLOCKED" } });
    if (input.decision === "APPROVED") await notifyPayrollRoles(tx, { organizationId: actor.organizationId, roleKeys: ["PAYROLL_ADMIN", "PAYROLL_PROCESSOR"], template: "hr-payroll-approved", subject: "Payroll run approved", runId: run.id, idempotencyStage: `approved:${approval.id}` });
    await appendHrAudit(tx, { organizationId: actor.organizationId, actorUserId: actor.userId, actorRole: actor.role, entityType: "HrPayrollRunApproval", entityId: approval.id, action: `unit9.payroll_run.${input.decision.toLowerCase()}`, reason: input.reason, correlationId: approval.correlationId });
    return approval;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function reviewUnit9Risk(db: PrismaClient, actor: Actor, runId: string, input: { riskId: string; disposition: "ACKNOWLEDGED" | "RESOLVED" | "ACCEPTED" | "WAIVED" | "BLOCKED"; reason: string }) {
  return db.$transaction(async (tx) => {
    const risk = await tx.hrPayrollRiskFinding.findFirst({ where: { id: input.riskId, organizationId: actor.organizationId, payrollRunId: runId, status: "OPEN" } });
    if (!risk) throw new Error("Open payroll risk is outside the tenant or no longer reviewable.");
    if (risk.severity === "BLOCKER" && ["ACCEPTED", "WAIVED"].includes(input.disposition)) throw new Error("Blocker payroll risks cannot be waived.");
    const reviewed = await tx.hrPayrollRiskFinding.update({ where: { id: risk.id }, data: { status: input.disposition, reviewedById: actor.userId, resolutionReason: input.reason, resolvedAt: new Date() } });
    await appendHrAudit(tx, { organizationId: actor.organizationId, actorUserId: actor.userId, actorRole: actor.role, entityType: "HrPayrollRiskFinding", entityId: risk.id, action: `unit9.risk.${input.disposition.toLowerCase()}`, reason: input.reason, correlationId: risk.correlationId });
    return reviewed;
  });
}

export async function createUnit9RetroTrigger(db: PrismaClient, actor: Actor, input: { sourceType: "UNIT4" | "UNIT5" | "UNIT6" | "UNIT8" | "PAYROLL"; sourceId: string; sourceVersion: string; previousVersion?: string; affectedFrom: Date; affectedTo?: Date }) {
  return db.$transaction(async (tx) => {
    if (input.previousVersion === input.sourceVersion) throw new Error("A retro trigger requires an actual source-version change.");
    const existing = await tx.hrPayrollRetroTrigger.findUnique({ where: { organizationId_sourceType_sourceId_sourceVersion: { organizationId: actor.organizationId, sourceType: input.sourceType, sourceId: input.sourceId, sourceVersion: input.sourceVersion } } });
    if (existing) return { trigger: existing, idempotent: true };
    const trigger = await tx.hrPayrollRetroTrigger.create({ data: { organizationId: actor.organizationId, ...input, treatment: "OFF_CYCLE_CORRECTION", correlationId: crypto.randomUUID() } });
    await appendHrAudit(tx, { organizationId: actor.organizationId, actorUserId: actor.userId, actorRole: actor.role, entityType: "HrPayrollRetroTrigger", entityId: trigger.id, action: "unit9.retro_trigger.created", newValues: { sourceType: input.sourceType, sourceId: input.sourceId, sourceVersion: input.sourceVersion, previousVersion: input.previousVersion, affectedFrom: input.affectedFrom, affectedTo: input.affectedTo }, correlationId: trigger.correlationId });
    return { trigger, idempotent: false };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function createUnit9ManualAdjustment(db: PrismaClient, actor: Actor, runId: string, input: { employeeId: string; category: string; amount: string; reason: string; evidence: Prisma.InputJsonValue }) {
  return db.$transaction(async (tx) => {
    const run = await tx.hrPayrollAuthoritativeRun.findFirst({ where: { id: runId, organizationId: actor.organizationId, status: { in: ["DRAFT", "CERTIFIED", "FROZEN"] } } });
    if (!run) throw new Error("Manual adjustment is not allowed for this tenant payroll state.");
    const amount = new Prisma.Decimal(input.amount); if (amount.isZero()) throw new Error("Manual adjustment cannot be zero.");
    const adjustment = await tx.hrPayrollManualAdjustment.create({ data: { organizationId: actor.organizationId, payrollRunId: run.id, employeeId: input.employeeId, category: input.category, amount, reason: input.reason, evidence: input.evidence, createdById: actor.userId, correlationId: crypto.randomUUID() } });
    await appendHrAudit(tx, { organizationId: actor.organizationId, actorUserId: actor.userId, actorRole: actor.role, entityType: "HrPayrollManualAdjustment", entityId: adjustment.id, action: "unit9.manual_adjustment.created", reason: input.reason, newValues: { employeeId: input.employeeId, category: input.category, amount: amount.toFixed(4) }, correlationId: adjustment.correlationId });
    return adjustment;
  });
}

export async function approveUnit9ManualAdjustment(db: PrismaClient, actor: Actor, adjustmentId: string, reason: string) {
  return db.$transaction(async (tx) => {
    const adjustment = await tx.hrPayrollManualAdjustment.findFirst({ where: { id: adjustmentId, organizationId: actor.organizationId, status: "PENDING" } });
    if (!adjustment) throw new Error("Pending manual adjustment is outside the tenant.");
    if (adjustment.createdById === actor.userId) throw new Error("Manual adjustment maker/checker separation prohibits self-approval.");
    const approved = await tx.hrPayrollManualAdjustment.update({ where: { id: adjustment.id }, data: { status: "APPROVED", approvedById: actor.userId, approvedAt: new Date() } });
    await appendHrAudit(tx, { organizationId: actor.organizationId, actorUserId: actor.userId, actorRole: actor.role, entityType: "HrPayrollManualAdjustment", entityId: adjustment.id, action: "unit9.manual_adjustment.approved", reason, correlationId: adjustment.correlationId });
    return approved;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function finalizeUnit9RunTx(tx: Prisma.TransactionClient, actor: Actor, runId: string) {
    const run = await tx.hrPayrollAuthoritativeRun.findFirst({ where: { id: runId, organizationId: actor.organizationId } });
    if (!run || run.status !== "APPROVED") throw new Error("Only an approved tenant payroll run may finalize.");
    await assertOfficialPayrollCandidateCertified(tx, actor.organizationId, run.id);
    const [jurisdiction, evidenceCount, snapshots, results, employeeBalanced, runBalanced, blockers, approvals] = await Promise.all([
      tx.hrPayrollJurisdictionVersion.findFirst({ where: { id: run.jurisdictionVersionId, organizationId: actor.organizationId } }),
      tx.hrPayrollRegulatoryEvidence.count({ where: { organizationId: actor.organizationId, jurisdictionVersionId: run.jurisdictionVersionId } }),
      tx.hrPayrollInputSnapshot.count({ where: { organizationId: actor.organizationId, payrollRunId: run.id } }),
      tx.hrPayrollAuthoritativeResult.count({ where: { organizationId: actor.organizationId, payrollRunId: run.id, authoritativeAt: { not: null } } }),
      tx.hrPayrollReconciliation.count({ where: { organizationId: actor.organizationId, payrollRunId: run.id, scope: "EMPLOYEE", balanced: true } }),
      tx.hrPayrollReconciliation.count({ where: { organizationId: actor.organizationId, payrollRunId: run.id, scope: "RUN", balanced: true } }),
      tx.hrPayrollRiskFinding.count({ where: { organizationId: actor.organizationId, payrollRunId: run.id, severity: "BLOCKER", status: "OPEN" } }),
      tx.hrPayrollRunApproval.count({ where: { organizationId: actor.organizationId, payrollRunId: run.id, decision: "APPROVED" } }),
    ]);
    if (!jurisdiction) throw new Error("Payroll jurisdiction version is missing.");
    assertCertifiedJurisdictionPackage([{ jurisdictionCode: "NG", status: jurisdiction.status, effectiveFrom: jurisdiction.effectiveFrom, effectiveTo: jurisdiction.effectiveTo, certifiedAt: jurisdiction.certifiedAt, sourceEvidenceCount: evidenceCount }], "NG", new Date());
    const finalizationHash = assertFinalizationReady({ jurisdictionCertified: true, certificationComplete: true, inputsFrozen: snapshots > 0, authoritativeCalculation: results > 0, employeeReconciliation: employeeBalanced === results, runReconciliation: runBalanced === 1, unresolvedBlockers: blockers, independentApproval: approvals > 0 });
    const finalized = await tx.hrPayrollAuthoritativeRun.updateMany({ where: { id: run.id, organizationId: actor.organizationId, status: "APPROVED", finalizedAt: null }, data: { status: "FINALIZED", finalizedAt: new Date(), finalizedById: actor.userId } });
    if (finalized.count !== 1) throw new Error("Payroll finalization lost a concurrent race.");
    await tx.hrPayrollAuthoritativeResult.updateMany({ where: { organizationId: actor.organizationId, payrollRunId: run.id, authoritativeAt: { not: null } }, data: { finalizedAt: new Date() } });
    const [period, finalizedResults] = await Promise.all([
      tx.hrPayrollCalendarPeriod.findFirstOrThrow({ where: { id: run.calendarPeriodId, organizationId: actor.organizationId } }),
      tx.hrPayrollAuthoritativeResult.findMany({ where: { organizationId: actor.organizationId, payrollRunId: run.id, authoritativeAt: { not: null } } }),
    ]);
    for (const result of finalizedResults) for (const entry of [
      { code: "GROSS", amount: result.grossEarnings }, { code: "TAXABLE", amount: result.taxableIncome }, { code: "PAYE", amount: result.paye },
      { code: "PAYE_DEDUCTED", amount: Prisma.Decimal.max(0, result.paye) },
      { code: "PAYE_REPAID", amount: Prisma.Decimal.max(0, result.paye.negated()) },
      { code: "EMPLOYEE_DEDUCTION", amount: result.employeeDeductions }, { code: "EMPLOYER_CONTRIBUTION", amount: result.employerContributions },
    ]) await tx.hrPayrollYtdLedgerEntry.upsert({ where: { organizationId_employeeId_accumulatorCode_payrollResultId_entryType: { organizationId: actor.organizationId, employeeId: result.employeeId, accumulatorCode: entry.code, payrollResultId: result.id, entryType: "PERIOD_RESULT" } }, create: { organizationId: actor.organizationId, employeeId: result.employeeId, taxYear: period.taxYear, accumulatorCode: entry.code, entryType: "PERIOD_RESULT", amount: entry.amount, payrollResultId: result.id, effectiveAt: period.endsAt, correlationId: crypto.randomUUID() }, update: {} });
    await appendHrAudit(tx, { organizationId: actor.organizationId, actorUserId: actor.userId, actorRole: actor.role, entityType: "HrPayrollAuthoritativeRun", entityId: run.id, action: "unit9.payroll_run.finalized", newValues: { finalizationHash }, correlationId: run.correlationId });
    return { runId: run.id, finalizationHash };
}

export async function finalizeUnit9Run(db: PrismaClient, actor: Actor, runId: string) {
  return db.$transaction((tx) => finalizeUnit9RunTx(tx, actor, runId), { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
