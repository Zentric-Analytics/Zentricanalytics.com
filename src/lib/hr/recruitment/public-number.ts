import type { Prisma } from '@prisma/client';

const prefixes = { APPLICANT: 'APP', APPLICATION: 'APL', VACANCY: 'VAC' } as const;

/** Retains the established reference format and allocates across all tenants. */
export async function nextRecruitmentPublicNumber(tx: Prisma.TransactionClient, kind: keyof typeof prefixes, now = new Date()) {
  const year = now.getUTCFullYear();
  if (!Number.isInteger(year)) throw new Error('A valid reference allocation date is required.');
  const sequence = await tx.hrRecruitmentGlobalNumberSequence.upsert({
    where: { kind_year: { kind, year } },
    create: { kind, year, lastValue: 1n },
    update: { lastValue: { increment: 1n } },
  });
  return `${prefixes[kind]}-${year}-${String(sequence.lastValue).padStart(6, '0')}`;
}
