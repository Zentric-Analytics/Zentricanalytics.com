import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prisma } from '../../src/lib/prisma';
import { deliverContactEnquiry } from '../../src/lib/contact-enquiry';
import { sealHrCredential } from '../../src/lib/hr/auth/crypto';
import { readReleaseMigrations, verifyReleaseMigrationLedger } from '../../scripts/hr-migration-ledger.mjs';

const target = new URL(process.env.DATABASE_URL ?? 'postgresql://missing/missing');
assert.equal(process.env.APP_ENV, 'test');
assert.equal(target.hostname, '127.0.0.1');
assert.equal(target.port, '55439');
assert.equal(target.pathname, '/za_mission_20261130');
const run = crypto.randomUUID();
const passed: string[] = [];
function pass(name: string) { passed.push(name); console.log(`PASS ${name}`); }

try {
  const identity = await prisma.$queryRaw<Array<{ database: string; port: number; host: string }>>`SELECT current_database() AS database, inet_server_port() AS port, inet_server_addr()::text AS host`;
  assert.deepEqual(identity, [{ database: 'za_mission_20261130', port: 55439, host: '127.0.0.1/32' }]);
  pass('isolated database target identity');
  const migrations = await readReleaseMigrations();
  await verifyReleaseMigrationLedger(prisma, migrations, 'test');
  const changedSource = migrations.map((item, index) => index === 0 ? { ...item, checksum: '0'.repeat(64) } : item);
  await assert.rejects(verifyReleaseMigrationLedger(prisma, changedSource, 'test'), /checksum differs/);
  await assert.rejects(verifyReleaseMigrationLedger(prisma, migrations.slice(0, -1), 'test'), /outside the candidate source/);
  pass('read-only release ledger accepts matching migrations and rejects checksum drift and an unsupported ledger entry');

  const store = {
    create: (data: Parameters<typeof prisma.contactEnquiry.create>[0]['data']) => prisma.contactEnquiry.create({ data }),
    findUnique: (input: Parameters<typeof prisma.contactEnquiry.findUnique>[0]) => prisma.contactEnquiry.findUnique(input),
    update: (input: Parameters<typeof prisma.contactEnquiry.update>[0]) => prisma.contactEnquiry.update(input),
  };
  let invocations = 0;
  const send = async () => { invocations++; return { provider: 'resend', status: 'sent', invoked: true, providerMessageId: 'synthetic-provider-acceptance' } as const; };
  const data = { fullName: 'Synthetic Contact', workEmail: 'synthetic@example.test', phoneNumber: '', organization: '', serviceNeed: 'Software Engineering', projectBudget: 'Not sure yet', message: 'Synthetic local database acceptance enquiry.' };
  const id = crypto.randomUUID();
  const results = await Promise.all(Array.from({ length: 8 }, () => deliverContactEnquiry({ store, seal: sealHrCredential, send }, id, data, 'owned@example.test')));
  assert(results.includes('ACCEPTED'));
  assert.equal(invocations, 1);
  const receipt = await prisma.contactEnquiry.findUniqueOrThrow({ where: { id } });
  assert.equal(receipt.status, 'ACCEPTED');
  assert(!receipt.payloadEncrypted.includes(data.message));
  assert.equal(await deliverContactEnquiry({ store, seal: sealHrCredential, send }, id, data, 'owned@example.test'), 'ACCEPTED');
  assert.equal(invocations, 1);
  pass('eight concurrent contact requests invoke the synthetic provider once, encrypt content, and replay safely');
  const uncertainId = crypto.randomUUID();
  const uncertainStore = { ...store, update: async () => { throw new Error('Synthetic post-acceptance persistence failure'); } };
  assert.equal(await deliverContactEnquiry({ store: uncertainStore, seal: sealHrCredential, send }, uncertainId, data, 'owned@example.test'), 'UNCERTAIN');
  assert.equal(await deliverContactEnquiry({ store, seal: sealHrCredential, send }, uncertainId, data, 'owned@example.test'), 'DISPATCHING');
  assert.equal(invocations, 2);
  pass('accepted contact outcome persistence failure retains intent and never replays');

  console.log(JSON.stringify({ run, passed, count: passed.length, provider: 'in-process synthetic acceptance only', target: '127.0.0.1:55439/za_mission_20261130', cleanup: 'Fixtures retained in dedicated disposable cluster; no shared records touched.' }, null, 2));
} finally { await prisma.$disconnect(); }
