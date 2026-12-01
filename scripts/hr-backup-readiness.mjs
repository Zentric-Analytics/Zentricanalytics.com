import { backupReadinessIssues } from "./hr-backup-policy.mjs";

const issues = backupReadinessIssues(process.env);
if (issues.length) {
  for (const issue of issues) console.error(`BLOCKED ${issue}`);
  process.exitCode = 1;
} else {
  console.info("PASS backup policy declarations are internally consistent. Actual provider custody and restore evidence still require operator verification.");
}
