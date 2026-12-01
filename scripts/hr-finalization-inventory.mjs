import { PrismaClient } from '@prisma/client';
import { pathToFileURL } from 'node:url';

/** Aggregate evidence only: no recipients, payloads, tokens, IDs or mutations. */
export async function finalizationInventory(prisma) {
  return prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
    const contact = await tx.$queryRawUnsafe(`SELECT status,
      CASE WHEN "lifecycleState"='PURGED' THEN 'purged-tombstone' WHEN "payloadEncrypted" ~ '^contact-v1[.][A-Za-z0-9_-]{1,48}[.]' THEN split_part("payloadEncrypted", '.', 2) ELSE 'legacy-or-unrecognized' END AS "keyVersion",
      count(*)::text AS count, min("createdAt") AS oldest, max("createdAt") AS newest
      FROM "ContactEnquiry" GROUP BY 1,2 ORDER BY 1,2`);
    const mail = await tx.$queryRawUnsafe(`SELECT status::text, "dispatchPhase"::text AS phase,
      "holdReason"::text AS "holdReason", "safetyContractVersion" AS "contractVersion",
      count(*)::text AS count, min("createdAt") AS oldest
      FROM "HrEmailOutbox" GROUP BY 1,2,3,4 ORDER BY 1,2,3,4`);
    const leave = await tx.$queryRawUnsafe(`SELECT
      (SELECT count(*)::text FROM "HrLeaveTransition" WHERE "appendOrder" IS NULL) AS "unorderedHistoricalTransitions",
      (SELECT count(*)::text FROM (SELECT "requestVersionId", "createdAt" FROM "HrLeaveTransition" WHERE "appendOrder" IS NULL GROUP BY 1,2 HAVING count(*) > 1) ties) AS "historicalTimestampTieGroups"`);
    const foreignKeys = await tx.$queryRawUnsafe(`SELECT count(*)::text AS count FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE c.contype='f' AND n.nspname='public'`);
    const contactGovernance = await tx.$queryRawUnsafe(`SELECT "lifecycleState", "jurisdictionCode", "legalHold", investigation, count(*)::text AS count,
      count(*) FILTER (WHERE "lifecycleState"='ACTIVE' AND ("nextReviewAt" IS NULL OR "nextReviewAt"<=CURRENT_TIMESTAMP))::text AS "activeReviewDue"
      FROM "ContactEnquiry" GROUP BY 1,2,3,4 ORDER BY 1,2,3,4`);
    return { observedAt: new Date().toISOString(), readOnly: true, contact, mail, leave, foreignKeys, contactGovernance,
      interpretation: 'Counts are review inputs, not release approval, verified delivery, replay authorization, retention deletion or historical ordering repair.' };
  }, { isolationLevel: 'RepeatableRead' });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const prisma = new PrismaClient();
  try { console.log(JSON.stringify(await finalizationInventory(prisma), null, 2)); }
  catch { console.error('BLOCKED read-only finalization inventory failed; database details withheld.'); process.exitCode = 1; }
  finally { await prisma.$disconnect(); }
}
