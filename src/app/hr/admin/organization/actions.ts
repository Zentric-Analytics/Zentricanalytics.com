"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { recordStructureRevision } from "@/lib/hr/organization/structure-revision";
import { prisma } from "@/lib/prisma";
import { appendHrAudit } from "@/lib/hr/audit";
import { requirePermission } from "@/lib/hr/permissions/authorize";
import { readHierarchy, validateParent } from "@/lib/hr/organization/hierarchy";
import { activeOn, hierarchyKind, managementReason, recordId, structureCreateInput, structureKind, structureLabels, structureName, structurePath } from "@/lib/hr/organization/record-input";
import { OrganizationInputError, expectedFormFailure, submitOrganizationForm, type OrganizationFormState } from "@/lib/hr/organization/form-result";
import { organizationImportKind, OrganizationImportFormatError, parseImportRow, parseOrganizationCsv } from "@/lib/hr/organization/import";
import { validateImportConflicts } from "@/lib/hr/organization/import-conflicts";
import { approveOrganizationChange, requestOrganizationChange } from "@/lib/hr/organization/restructuring";

const conflicts = {
  code: "That code is already in use in this organization.",
  level: "That grade level is already in use in this organization.",
};

function requireRelated(record: unknown, field: string, label: string) {
  if (!record) throw new OrganizationInputError(field, `Select an active ${label} in this organization for the effective date.`);
}

export async function createOrganizationRecordAction(formData: FormData) {
  const auth = await requirePermission("organization.structure.manage");
  const input = structureCreateInput.parse(Object.fromEntries(formData));
  const organizationId = auth.user.organizationId;
  const identity = { organizationId, code: input.code };
  const named = { ...identity, name: input.name };
  await prisma.$transaction(async tx => {
    let record: { id: string };
    switch (input.kind) {
      case "legal-entity":
        record = await tx.hrLegalEntity.create({ data: { ...named, countryCode: input.countryCode, defaultCurrency: input.currency, timezone: input.timezone, effectiveFrom: input.effectiveFrom } });
        break;
      case "business-unit":
      case "location":
      case "cost-center": {
        const { legalEntityId, parentId, effectiveFrom } = input;
        const entity = await tx.hrLegalEntity.findFirst({ where: { id: legalEntityId, organizationId, ...activeOn(effectiveFrom) }, select: { id: true } });
        requireRelated(entity, "legalEntityId", "legal entity");
        if (parentId) validateParent(await readHierarchy(tx, organizationId, input.kind), { parentId, scopeId: legalEntityId, date: effectiveFrom });
        const common = { ...named, legalEntityId, effectiveFrom };
        if (input.kind === "business-unit") record = await tx.hrBusinessUnit.create({ data: { ...common, parentBusinessUnitId: parentId } });
        else if (input.kind === "location") record = await tx.hrLocation.create({ data: { ...common, parentLocationId: parentId, locationType: input.locationType, countryCode: input.countryCode, timezone: input.timezone } });
        else record = await tx.hrCostCenter.create({ data: { ...common, parentCostCenterId: parentId, currency: input.currency } });
        break;
      }
      case "division": {
        const { businessUnitId, parentId, effectiveFrom } = input;
        const unit = await tx.hrBusinessUnit.findFirst({ where: { id: businessUnitId, organizationId, ...activeOn(effectiveFrom), legalEntity: { organizationId, ...activeOn(effectiveFrom) } }, select: { id: true } });
        requireRelated(unit, "businessUnitId", "business unit");
        if (parentId) validateParent(await readHierarchy(tx, organizationId, input.kind), { parentId, scopeId: businessUnitId, date: effectiveFrom });
        record = await tx.hrDivision.create({ data: { ...named, businessUnitId, parentDivisionId: parentId, effectiveFrom } });
        break;
      }
      case "job-family":
        record = await tx.hrJobFamily.create({ data: named });
        break;
      case "job": {
        const family = await tx.hrJobFamily.findFirst({ where: { id: input.jobFamilyId, organizationId, status: "ACTIVE" }, select: { id: true } });
        requireRelated(family, "jobFamilyId", "job family");
        record = await tx.hrJobProfile.create({ data: { ...identity, jobFamilyId: input.jobFamilyId, title: input.name } });
        break;
      }
      case "grade": {
        const { kind: _kind, ...grade } = input;
        record = await tx.hrGrade.create({ data: { ...grade, organizationId } });
        break;
      }
    }
    await appendHrAudit(tx, { organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: input.kind, entityId: record.id, action: "hr.organization.structure.created", newValues: { kind: input.kind, code: input.code, name: input.name }, reason: "Created through organization administration" });
  }, { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/organization");
  revalidatePath(structurePath(input.kind));
}

export async function createOrganizationRecordWithStateAction(_previous: OrganizationFormState, data: FormData) {
  const kind = structureKind.safeParse(data.get("kind"));
  return submitOrganizationForm(data, createOrganizationRecordAction, kind.success ? `${structureLabels[kind.data]} created.` : "Record created.", conflicts);
}

const hierarchyChangeInput = z.object({ kind: hierarchyKind, id: recordId, parentId: recordId.or(z.literal("")).transform(value => value || null), reason: managementReason });

async function changeHierarchyParent(data: FormData) {
  const auth = await requirePermission("organization.structure.manage");
  const input = hierarchyChangeInput.parse(Object.fromEntries(data));
  const organizationId = auth.user.organizationId;
  await prisma.$transaction(async tx => {
    const date = new Date();
    const records = await readHierarchy(tx, organizationId, input.kind);
    const record = records.find(item => item.id === input.id);
    if (!record || record.status !== "ACTIVE" || record.effectiveFrom > date || (record.effectiveTo && record.effectiveTo <= date)) {
      throw new OrganizationInputError("id", "This record is no longer active for hierarchy changes.");
    }
    validateParent(records, { ...input, scopeId: record.scopeId, date });
    if (record.parentId === input.parentId) throw new OrganizationInputError("parentId", "Choose a different parent to save a change.");
    const where = { id: input.id };
    switch (input.kind) {
      case "business-unit": await tx.hrBusinessUnit.update({ where, data: { parentBusinessUnitId: input.parentId } }); break;
      case "division": await tx.hrDivision.update({ where, data: { parentDivisionId: input.parentId } }); break;
      case "location": await tx.hrLocation.update({ where, data: { parentLocationId: input.parentId } }); break;
      case "cost-center": await tx.hrCostCenter.update({ where, data: { parentCostCenterId: input.parentId } }); break;
    }
    await recordStructureRevision(tx, { organizationId, entityType: input.kind, entityId: input.id, actorUserId: auth.user.id, date, previous: { parentId: record.parentId }, current: { parentId: input.parentId } });
    await appendHrAudit(tx, { organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: input.kind, entityId: input.id, action: "hr.organization.structure.parent_changed", previousValues: { parentId: record.parentId }, newValues: { parentId: input.parentId }, reason: input.reason });
  }, { isolationLevel: "Serializable" });
  revalidatePath(structurePath(input.kind));
  revalidatePath("/hr/admin/organization");
}

export async function changeHierarchyParentWithStateAction(_previous: OrganizationFormState, data: FormData) {
  return submitOrganizationForm(data, changeHierarchyParent, "Parent updated.");
}

const renameInput = z.object({ kind: structureKind, id: recordId, name: structureName, reason: managementReason });

async function renameOrganizationRecord(data: FormData) {
  const auth = await requirePermission("organization.structure.manage");
  const { kind, id, name, reason } = renameInput.parse(Object.fromEntries(data));
  const organizationId = auth.user.organizationId;
  await prisma.$transaction(async tx => {
    const date = new Date();
    const where = { id, organizationId, status: "ACTIVE" as const };
    const dated = { ...where, ...activeOn(date) };
    const record = kind === "legal-entity" ? await tx.hrLegalEntity.findFirst({ where: dated, select: { name: true } })
      : kind === "business-unit" ? await tx.hrBusinessUnit.findFirst({ where: dated, select: { name: true } })
      : kind === "division" ? await tx.hrDivision.findFirst({ where: dated, select: { name: true } })
      : kind === "location" ? await tx.hrLocation.findFirst({ where: dated, select: { name: true } })
      : kind === "cost-center" ? await tx.hrCostCenter.findFirst({ where: dated, select: { name: true } })
      : kind === "job-family" ? await tx.hrJobFamily.findFirst({ where, select: { name: true } })
      : kind === "job" ? await tx.hrJobProfile.findFirst({ where, select: { title: true } })
      : await tx.hrGrade.findFirst({ where, select: { name: true } });
    if (!record) throw new OrganizationInputError("id", "Only records active today can be renamed here.");
    const previous = { name: "name" in record ? record.name : record.title };
    if (previous.name === name) throw new OrganizationInputError("name", "Enter a different name before saving.");
    switch (kind) {
      case "legal-entity": await tx.hrLegalEntity.update({ where, data: { name } }); break;
      case "business-unit": await tx.hrBusinessUnit.update({ where, data: { name } }); break;
      case "division": await tx.hrDivision.update({ where, data: { name } }); break;
      case "location": await tx.hrLocation.update({ where, data: { name } }); break;
      case "cost-center": await tx.hrCostCenter.update({ where, data: { name } }); break;
      case "job-family": await tx.hrJobFamily.update({ where, data: { name } }); break;
      case "job": await tx.hrJobProfile.update({ where, data: { title: name } }); break;
      case "grade": await tx.hrGrade.update({ where, data: { name } }); break;
    }
    await recordStructureRevision(tx, { organizationId, entityType: kind, entityId: id, actorUserId: auth.user.id, date, previous, current: { name } });
    await appendHrAudit(tx, { organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: kind, entityId: id, action: "hr.organization.structure.renamed", previousValues: previous, newValues: { name }, reason });
  }, { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/organization", "page");
  revalidatePath(structurePath(kind));
}

export async function renameOrganizationRecordWithStateAction(_previous: OrganizationFormState, data: FormData) {
  return submitOrganizationForm(data, renameOrganizationRecord, "Name updated.");
}

async function validateOrganizationImportAction(formData: FormData) {
  const auth = await requirePermission("organization.structure.import");
  const kind = organizationImportKind.parse(formData.get("kind"));
  const file = formData.get("file");
  if (!(file instanceof File) || !file.size || file.size > 2_000_000 || !file.name.toLowerCase().endsWith(".csv")) {
    throw new OrganizationInputError("file", "Upload a CSV file no larger than 2 MB.");
  }
  const parsed = parseOrganizationCsv(kind, await file.text());
  const organizationId = auth.user.organizationId;
  await prisma.$transaction(async tx => {
    const rows = await validateImportConflicts(tx, organizationId, kind, parsed);
    const invalidCount = rows.filter(row => !row.valid).length;
    const created = await tx.hrOrganizationImportBatch.create({
      data: {
        organizationId, kind, originalName: file.name, rowCount: rows.length,
        validCount: rows.length - invalidCount, invalidCount, createdById: auth.user.id,
        rows: { create: rows.map(row => ({ rowNumber: row.rowNumber, payload: row.payload, valid: row.valid, errors: row.errors })) },
      },
    });
    await appendHrAudit(tx, { organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrOrganizationImportBatch", entityId: created.id, action: "hr.organization.import.validated", newValues: { kind, rowCount: rows.length, invalidCount }, reason: "Validated organization CSV import" });
  }, { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/organization");
}

export async function validateOrganizationImportWithStateAction(_previous: OrganizationFormState, data: FormData) {
  try {
    return await submitOrganizationForm(data, validateOrganizationImportAction, "Validation complete. Review the row counts and any errors before committing.");
  } catch (error) {
    if (error instanceof OrganizationImportFormatError) return { status: "error" as const, message: error.message };
    throw error;
  }
}

export async function commitOrganizationImportWithStateAction(_previous: OrganizationFormState, data: FormData): Promise<OrganizationFormState> {
  const auth = await requirePermission("organization.structure.import");
  const parsed = recordId.safeParse(data.get("batchId"));
  if (!parsed.success) return { status: "error", message: "Select a valid import batch." };
  const organizationId = auth.user.organizationId;
  const commit = () => prisma.$transaction(async tx => {
    const batch = await tx.hrOrganizationImportBatch.findFirst({
      where: { id: parsed.data, organizationId, status: "VALIDATED", invalidCount: 0 },
      include: { rows: { orderBy: { rowNumber: "asc" } } },
    });
    if (!batch) throw new OrganizationInputError("batchId", "This batch is no longer ready to commit. Review the import list.");
    const kind = organizationImportKind.parse(batch.kind);
    const rows = await validateImportConflicts(tx, organizationId, kind, batch.rows.map(row => parseImportRow(kind, row.rowNumber, row.payload as Record<string, string>)));
    const invalidRows = rows.filter(row => !row.valid);
    const actor = { organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0], entityType: "HrOrganizationImportBatch", entityId: batch.id };
    if (invalidRows.length) {
      const idsByRowNumber = new Map(batch.rows.map(row => [row.rowNumber, row.id]));
      for (const row of invalidRows) {
        await tx.hrOrganizationImportRow.update({ where: { id: idsByRowNumber.get(row.rowNumber)! }, data: { valid: false, errors: row.errors } });
      }
      await tx.hrOrganizationImportBatch.update({ where: { id: batch.id }, data: { validCount: rows.length - invalidRows.length, invalidCount: invalidRows.length } });
      await appendHrAudit(tx, { ...actor, action: "hr.organization.import.revalidated", newValues: { invalidCount: invalidRows.length }, reason: "Conflicts prevented commit" });
      return false;
    }
    const effectiveFrom = new Date(new Date().toISOString().slice(0, 10));
    for (const [index, row] of rows.entries()) {
      const input = row.normalized!;
      let committedId: string;
      if (input.kind === "legal-entity") {
        const { code, name, countryCode, currency: defaultCurrency, timezone } = input;
        committedId = (await tx.hrLegalEntity.create({ data: { organizationId, code, name, countryCode, defaultCurrency, timezone, effectiveFrom } })).id;
      } else if (input.kind === "job-family") {
        committedId = (await tx.hrJobFamily.create({ data: { organizationId, code: input.code, name: input.name } })).id;
      } else {
        const { kind: _kind, ...grade } = input;
        committedId = (await tx.hrGrade.create({ data: { organizationId, ...grade } })).id;
      }
      await tx.hrOrganizationImportRow.update({ where: { id: batch.rows[index].id }, data: { committedId } });
    }
    await tx.hrOrganizationImportBatch.update({ where: { id: batch.id }, data: { status: "COMMITTED", committedById: auth.user.id, committedAt: new Date() } });
    await appendHrAudit(tx, { ...actor, action: "hr.organization.import.committed", newValues: { kind, rowCount: batch.rowCount }, reason: "Committed validated organization CSV import" });
    return true;
  }, { isolationLevel: "Serializable", timeout: 60_000 });
  try {
    let committed;
    try {
      committed = await commit();
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || !["P2002", "P2034"].includes(error.code)) throw error;
      // Roll back the entire failed transaction before rechecking the batch and live records.
      committed = await commit();
    }
    revalidatePath("/hr/admin/organization");
    revalidatePath("/hr/admin/legal-entities");
    revalidatePath("/hr/admin/job-families");
    revalidatePath("/hr/admin/grades");
    return committed ? { status: "success", message: "Import committed." }
      : { status: "error", message: "The batch has conflicts. Review the row errors, correct the CSV, and upload it again." };
  } catch (error) {
    return expectedFormFailure(error, conflicts);
  }
}

const changeInput = z.object({ entityType: z.enum(["DEPARTMENT", "TEAM", "POSITION"]), entityId: z.string().cuid(), effectiveAt: z.coerce.date(), name: z.string().trim().min(2).max(160), reason: z.string().trim().min(3).max(500) });
export async function requestOrganizationChangeAction(formData: FormData) {
  const auth = await requirePermission("organization.structure.manage");
  const input = changeInput.parse(Object.fromEntries(formData));
  await prisma.$transaction(tx => requestOrganizationChange(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0] }, input), { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/organization");
}

export async function approveOrganizationChangeAction(formData: FormData) {
  const auth = await requirePermission("organization.position.approve");
  const changeId = z.string().cuid().parse(formData.get("changeId"));
  const reason = z.string().trim().min(3).max(500).parse(formData.get("reason"));
  await prisma.$transaction(tx => approveOrganizationChange(tx, { organizationId: auth.user.organizationId, actorUserId: auth.user.id, actorRole: auth.roles[0] }, changeId, reason), { isolationLevel: "Serializable" });
  revalidatePath("/hr/admin/organization");
}

export async function requestOrganizationChangeWithStateAction(_previous: OrganizationFormState, data: FormData) {
  return submitOrganizationForm(data, requestOrganizationChangeAction, "Change requested for independent approval.");
}

export async function approveOrganizationChangeWithStateAction(_previous: OrganizationFormState, data: FormData) {
  return submitOrganizationForm(data, approveOrganizationChangeAction, "Change approved and scheduled.");
}
