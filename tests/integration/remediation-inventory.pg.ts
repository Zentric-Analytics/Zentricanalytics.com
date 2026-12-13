import { expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { finalizationInventory } from '../../scripts/hr-finalization-inventory.mjs';

it('runs aggregate inventory read-only without exposing personal payloads or changing records', async () => {
  const url = new URL(process.env.DATABASE_URL!);
  expect([process.env.APP_ENV, url.hostname, url.port, url.pathname]).toEqual(['test', '127.0.0.1', '55439', '/za_mission_20261130']);
  const db = new PrismaClient();
  try {
    const counts = () => Promise.all([db.contactEnquiry.count(), db.hrEmailOutbox.count(), db.$queryRaw`SELECT count(*)::int AS rows FROM "HrLeaveTransition"`, db.hrAuditEvent.count()]);
    const before = await counts();
    const result = await finalizationInventory(db);
    expect(result.readOnly).toBe(true);
    expect(result).toHaveProperty('leave');
    expect(result).toHaveProperty('foreignKeys');
    for (const field of ['recipient', 'payloadEncrypted', 'subject', 'providerMessageId', 'requestVersionId']) expect(JSON.stringify(result)).not.toContain(`"${field}"`);
    expect(await counts()).toEqual(before);
  } finally { await db.$disconnect(); }
});
