import { PrismaClient } from "@prisma/client";
import { restoreTargetIssues } from "./hr-restore-target.mjs";

const targetIssues = restoreTargetIssues(process.env);
if (targetIssues.length) {
  for (const issue of targetIssues) console.error(`BLOCKED ${issue}`);
  process.exit(1);
}

const prisma = new PrismaClient();
try {
  await prisma.$queryRaw`SELECT 1`;
  const [organizations, users, employees, audits, outbox, workflows] = await Promise.all([
    prisma.hrOrganization.count(), prisma.hrUser.count(), prisma.hrEmployee.count(),
    prisma.hrAuditEvent.count(), prisma.hrEmailOutbox.count(), prisma.hrWorkflowInstance.count(),
  ]);
  if (!organizations || !users || !audits) throw new Error("Restored database is missing required foundation records.");
  console.info(`PASS isolated restore is queryable: organizations=${organizations}, users=${users}, employees=${employees}, audits=${audits}, outbox=${outbox}, workflows=${workflows}. No data was changed.`);
} catch {
  console.error("BLOCKED isolated restore verification failed. Database details are intentionally hidden.");
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
