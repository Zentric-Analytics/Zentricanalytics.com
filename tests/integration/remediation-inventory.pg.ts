import { expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { finalizationInventory } from '../../scripts/hr-finalization-inventory.mjs';

it('runs aggregate inventory read-only without exposing personal payloads or changing records', async () => {
  const url = new URL(process.env.DATABASE_URL!);
  expect([process.env.APP_ENV, url.hostname, url.port]).toEqual(['test', '127.0.0.1', '55439']);
  expect(['/za_mission_20261130', '/zentric_purge_acceptance_final', '/zentric_final_release_acceptance_20261214']).toContain(url.pathname);
  const db = new PrismaClient();
  try {
    const counts = () => Promise.all([db.contactEnquiry.count(), db.hrEmailOutbox.count(), db.hrAuditEvent.count()]);
    const before = await counts();
    const result = await finalizationInventory(db);
    expect(result.readOnly).toBe(true);
    expect(result).toHaveProperty('contactGovernance');
    expect(result).toHaveProperty('foreignKeys');
    for (const field of ['recipient', 'payloadEncrypted', 'subject', 'providerMessageId', 'requestVersionId']) expect(JSON.stringify(result)).not.toContain(`"${field}"`);
    expect(await counts()).toEqual(before);
  } finally { await db.$disconnect(); }
});
