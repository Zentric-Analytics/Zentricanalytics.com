import { z } from "zod";

export const startLifecycleInput = z.object({
  employeeId: z.string().cuid(),
  templateId: z.string().cuid(),
  effectiveDate: z.coerce.date(),
  separationType: z.enum(["RESIGNATION", "TERMINATION", "REDUNDANCY", "RETIREMENT", "CONTRACT_EXPIRY", "DEATH_IN_SERVICE", "OTHER"]).default("OTHER"),
  knowledgeTransferToId: z.string().cuid().optional().or(z.literal("")).transform((value) => value || undefined),
  reason: z.string().trim().max(1000).optional().or(z.literal("")).transform((value) => value || undefined),
  payrollStopDate: z.coerce.date().optional().or(z.literal("")).transform((value) => value === "" ? undefined : value),
  finalPayrollRequired: z.enum(["yes", "no"]).optional().transform((value) => value === undefined ? undefined : value === "yes"),
  leaveReconciliation: z.string().trim().max(2000).optional().or(z.literal("")).transform((value) => value || undefined),
});
export const completeLifecycleTaskInput = z.object({
  taskId: z.string().cuid(),
  completionNotes: z.string().trim().min(3).max(2000),
  evidenceReference: z.string().trim().max(500).optional().or(z.literal("")).transform((value) => value || undefined),
});

export type StandardLifecycleTask = {
  key: string; title: string; ownerType: "HR" | "IT" | "SUPERVISOR" | "EMPLOYEE" | "PAYROLL";
  dueOffsetDays: number; required: boolean; predecessorKeys?: string[]; instructions?: string;
};

export const standardOffboardingTasks: StandardLifecycleTask[] = [
  { key: "exit-plan", title: "Confirm exit plan and final date", ownerType: "HR", dueOffsetDays: -10, required: true },
  { key: "knowledge-transfer", title: "Complete knowledge transfer", ownerType: "SUPERVISOR", dueOffsetDays: -2, required: true, predecessorKeys: ["exit-plan"] },
  { key: "asset-return", title: "Return all assigned assets", ownerType: "EMPLOYEE", dueOffsetDays: 0, required: true, predecessorKeys: ["exit-plan"] },
  { key: "final-payroll", title: "Review final payroll and deductions", ownerType: "PAYROLL", dueOffsetDays: 2, required: true, predecessorKeys: ["exit-plan"] },
  { key: "leave-reconciliation", title: "Reconcile leave balance and final entitlement", ownerType: "HR", dueOffsetDays: 1, required: true, predecessorKeys: ["exit-plan"] },
  { key: "account-close", title: "Revoke accounts, sessions and system access", ownerType: "IT", dueOffsetDays: 0, required: true, predecessorKeys: ["knowledge-transfer"] },
  { key: "company-email-disable", title: "Disable company email", ownerType: "IT", dueOffsetDays: 0, required: true, predecessorKeys: ["knowledge-transfer"] },
  { key: "exit-interview", title: "Record exit interview", ownerType: "HR", dueOffsetDays: 3, required: false, predecessorKeys: ["exit-plan"] },
  { key: "exit-documents", title: "Issue and archive exit documents", ownerType: "HR", dueOffsetDays: 5, required: true, predecessorKeys: ["final-payroll"] },
  { key: "final-communication", title: "Send final communication to personal email", ownerType: "HR", dueOffsetDays: 5, required: true, predecessorKeys: ["exit-documents"] },
];

export function dueDate(effectiveDate: Date, offsetDays: number) {
  const value = new Date(effectiveDate);
  value.setUTCDate(value.getUTCDate() + offsetDays);
  return value;
}

export function taskIsUnblocked(predecessorKeys: string[], completedKeys: Set<string>) {
  return predecessorKeys.every((key) => completedKeys.has(key));
}
