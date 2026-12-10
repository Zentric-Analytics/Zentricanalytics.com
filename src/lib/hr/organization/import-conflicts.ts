import type { Prisma } from "@prisma/client";
import type { OrganizationImportKind, OrganizationImportRow } from "./import";

export async function validateImportConflicts(tx: Prisma.TransactionClient, organizationId: string, kind: OrganizationImportKind, rows: OrganizationImportRow[]) {
  const codeCounts = new Map<string, number>();
  const levelCounts = new Map<number, number>();
  for (const { normalized } of rows) {
    if (!normalized) continue;
    codeCounts.set(normalized.code, (codeCounts.get(normalized.code) ?? 0) + 1);
    if (normalized.kind === "grade") levelCounts.set(normalized.level, (levelCounts.get(normalized.level) ?? 0) + 1);
  }
  const codes = [...codeCounts.keys()];
  const levels = [...levelCounts.keys()];
  const where = { organizationId, code: { in: codes } };
  const current = kind === "legal-entity" ? await tx.hrLegalEntity.findMany({ where, select: { code: true } })
    : kind === "job-family" ? await tx.hrJobFamily.findMany({ where, select: { code: true } })
    : await tx.hrGrade.findMany({ where: { organizationId, OR: [{ code: { in: codes } }, { level: { in: levels } }] }, select: { code: true, level: true } });
  const currentCodes = new Set(current.map(record => record.code));
  const currentLevels = new Set(current.flatMap(record => "level" in record ? [record.level] : []));
  return rows.map(row => {
    const { normalized } = row;
    if (!normalized) return row;
    const errors = [...row.errors];
    if ((codeCounts.get(normalized.code) ?? 0) > 1) errors.push(`Code ${normalized.code} appears more than once in this file.`);
    if (currentCodes.has(normalized.code)) errors.push(`Code ${normalized.code} is already in use in this organization.`);
    if (normalized.kind === "grade") {
      if ((levelCounts.get(normalized.level) ?? 0) > 1) errors.push(`Grade level ${normalized.level} appears more than once in this file.`);
      if (currentLevels.has(normalized.level)) errors.push(`Grade level ${normalized.level} is already in use in this organization.`);
    }
    return { ...row, valid: errors.length === 0, errors };
  });
}
