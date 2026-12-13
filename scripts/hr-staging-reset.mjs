// Read-only staging inventory. The destructive release requires a separately reviewed manifest.
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";

const target = {
  service: "srv-d8s6ovvavr4c73fctksg",
  databaseHost: "dpg-d8s9itj6sc1c73c6vsl0-a",
  baseUrl: "https://staging.zentricanalytics.com",
};

assert.equal(process.argv.length, 2, "This inventory does not accept execution options.");
const url = new URL(process.env.DATABASE_URL ?? "postgresql://invalid/invalid");
assert.equal(process.env.APP_ENV, "staging", "Wrong application environment.");
assert.equal(process.env.RENDER_SERVICE_ID, target.service, "Wrong Render service.");
assert.equal(process.env.APPLICATION_BASE_URL?.replace(/\/$/, ""), target.baseUrl, "Wrong application URL.");
assert.equal(url.hostname.split(".")[0], target.databaseHost, "Wrong PostgreSQL host.");

const database = new PrismaClient();
try {
  const inventory = await database.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    await tx.$executeRaw`SET LOCAL statement_timeout = '45s'`;
    const tables = await tx.$queryRaw`
      SELECT schemaname AS schema, tablename AS name,
             format('%I.%I', schemaname, tablename) AS qualified
      FROM pg_catalog.pg_tables
      WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
      ORDER BY schemaname, tablename`;
    const tableCounts = {};
    for (const table of tables) {
      // PostgreSQL itself quotes both identifiers from its catalog.
      const [count] = await tx.$queryRawUnsafe(`SELECT count(*)::text AS rows FROM ${table.qualified}`);
      tableCounts[table.qualified] = count.rows;
    }

    const [primary] = await tx.$queryRaw`
      SELECT count(*)::int AS designated,
        count(*) FILTER (WHERE u.status='ACTIVE' AND u."deletedAt" IS NULL AND u."suspendedAt" IS NULL
          AND u."passwordHash" IS NOT NULL AND u."mfaEnabled" AND u."mfaSecretEncrypted" IS NOT NULL)::int AS credentialReady,
        count(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM public."HrUserRole" g JOIN public."HrRole" r ON g."roleId"=r.id
          WHERE g."userId"=u.id AND r."organizationId"=u."organizationId"
            AND g."revokedAt" IS NULL AND r.key='ADMIN'
        ))::int AS activeAdminGrant,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public."HrEmployee" e WHERE e."userId"=u.id))::int AS linkedEmployee
      FROM public."HrUser" u WHERE u."isPrimaryAdmin"`;
    const migrations = await tx.$queryRaw`
      SELECT migration_name AS name, checksum, finished_at AS "finishedAt", rolled_back_at AS "rolledBackAt"
      FROM public."_prisma_migrations" ORDER BY started_at, migration_name`;
    return { primary, tableCounts, migrations };
  }, { isolationLevel: "RepeatableRead", timeout: 120_000 });
  console.info(JSON.stringify(inventory, null, 2));
} finally {
  await database.$disconnect();
}
