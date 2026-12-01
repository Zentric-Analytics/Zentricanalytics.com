import { PrismaClient } from '@prisma/client';
import { verifyRecruitmentReleaseSafety } from './hr-recruitment-release.mjs';

const migrationUrl = process.env.MIGRATION_DATABASE_URL;
const prisma = new PrismaClient(migrationUrl ? { datasources: { db: { url: migrationUrl } } } : undefined);
const runtime = new PrismaClient();
try {
  const result = await verifyRecruitmentReleaseSafety(prisma, process.env, runtime);
  console.info(`PASS read-only recruitment release admission. Reference columns checked: ${result.inspectedReferenceColumns}; pending cutover: ${result.pendingCutover}. This does not authorize migration or deployment.`);
} catch {
  console.error('BLOCKED recruitment release admission. Review numeric history, writer fencing and the approved cutover manifest. No data was changed.');
  process.exitCode = 1;
} finally { await prisma.$disconnect(); await runtime.$disconnect(); }
