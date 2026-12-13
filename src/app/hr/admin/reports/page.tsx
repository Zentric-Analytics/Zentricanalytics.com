import Link from "next/link";
import { Prisma } from "@prisma/client";
import { Download } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/hr/permissions/authorize";
import { reportPeriod } from "@/lib/hr/reports/metrics";

export default async function ReportsPage() {
  const auth = await requirePermission("report.read");
  const organizationId = auth.user.organizationId;
  const now = new Date();
  const period = reportPeriod(now.getUTCFullYear());
  const canHr = auth.permissions.has("employee.read_all");
  const canLeave = auth.permissions.has("leave.read_all");
  const canPayroll = auth.permissions.has("payroll.read") && auth.permissions.has("payroll.read_salary");
  const canWorkflow = auth.permissions.has("workflow.review");
  const [recruitmentGroups, leaveGroups, payrollRuns, workflowGroups, lifecycleDue] = await Promise.all([
    canHr ? prisma.jobApplication.groupBy({ by: ["status"], where: { organizationId, deletedAt: null, createdAt: { gte: period.startsAt, lt: period.endsAt } }, _count: { _all: true } }) : Promise.resolve([]),
    canLeave ? prisma.hrLeaveRequest.groupBy({ by: ["status"], where: { organizationId, startDate: { gte: period.startsAt, lt: period.endsAt } }, _count: { _all: true }, _sum: { amount: true } }) : Promise.resolve([]),
    canPayroll ? prisma.hrPayrollRun.findMany({ where: { organizationId, status: { in: ["CALCULATED", "REVIEWED", "APPROVED", "LOCKED", "PAID"] }, period: { startsAt: { gte: period.startsAt, lt: period.endsAt } } }, include: { period: true, items: { select: { grossEarnings: true, totalDeductions: true, netPay: true } } }, orderBy: [{ period: { startsAt: "desc" } }, { version: "desc" }], take: 12 }) : Promise.resolve([]),
    canWorkflow ? prisma.hrWorkflowInstance.groupBy({ by: ["status"], where: { organizationId, startedAt: { gte: period.startsAt, lt: period.endsAt } }, _count: { _all: true } }) : Promise.resolve([]),
    canWorkflow ? prisma.hrLifecycleTask.count({ where: { organizationId, status: { in: ["PENDING", "IN_PROGRESS"] }, dueAt: { lt: now } } }) : Promise.resolve(0),
  ]);
  return <main><div className="hr-page-heading"><div><h1 className="hr-page-title">Reports & Analytics</h1><p className="hr-page-subtitle">Tenant-scoped live metrics for {now.getUTCFullYear()}. Protected modules appear only when your permissions allow them.</p></div>{auth.permissions.has("report.export") && <details className="hr-export-menu"><summary className="btn btn-primary"><Download size={16}/> Export reports</summary><div>
    {canHr && <><Link className="btn btn-secondary" href="/api/hr/reports/recruitment">Hiring pipeline CSV</Link><Link className="btn btn-secondary" href="/api/hr/reports/employees">Employees CSV</Link><Link className="btn btn-secondary" href="/api/hr/reports/supervisors">Supervisor assignments CSV</Link><Link className="btn btn-secondary" href="/api/hr/reports/offboarding">Offboarding CSV</Link></>}
    {canLeave && <><Link className="btn btn-secondary" href="/api/hr/reports/leave">Leave history CSV</Link><Link className="btn btn-secondary" href="/api/hr/reports/leave-balances">Leave balances CSV</Link></>}
    {canPayroll && <><Link className="btn btn-secondary" href="/api/hr/reports/payroll">Payroll summary CSV</Link><Link className="btn btn-secondary" href="/api/hr/reports/payslips">Payslip register CSV</Link>{auth.permissions.has("payroll.read_bank_details") && <Link className="btn btn-secondary" href="/api/hr/reports/payroll-bank-schedule">Bank schedule CSV</Link>}</>}
    {auth.permissions.has("audit.read") && <Link className="btn btn-secondary" href="/api/hr/reports/audit">Audit CSV</Link>}
  </div></details>}</div>
    <div className="hr-report-grid">
      {canHr && <section className="rounded-2xl bg-white p-5"><h2 className="font-bold">Hiring pipeline</h2><table className="mt-4 w-full text-left text-sm"><thead><tr><th>Status</th><th>Applications</th></tr></thead><tbody>{recruitmentGroups.map((group) => <tr className="border-t" key={group.status}><td className="py-2">{group.status}</td><td>{group._count._all}</td></tr>)}</tbody></table></section>}
      {canLeave && <section className="rounded-2xl bg-white p-5"><h2 className="font-bold">Leave analytics</h2><table className="mt-4 w-full text-left text-sm"><thead><tr><th>Status</th><th>Requests</th><th>Amount</th></tr></thead><tbody>{leaveGroups.map((group) => <tr className="border-t" key={group.status}><td className="py-2">{group.status}</td><td>{group._count._all}</td><td>{group._sum.amount?.toString() ?? "0"}</td></tr>)}</tbody></table></section>}
      {canWorkflow && <section className="rounded-2xl bg-white p-5"><h2 className="font-bold">Workflow operations</h2><p className="mt-3 text-sm"><span className="text-3xl font-bold">{lifecycleDue}</span> overdue lifecycle tasks</p><table className="mt-4 w-full text-left text-sm"><tbody>{workflowGroups.map((group) => <tr className="border-t" key={group.status}><td className="py-2">{group.status}</td><td>{group._count._all}</td></tr>)}</tbody></table></section>}
      {canPayroll && <section className="rounded-2xl bg-white p-5 xl:col-span-2"><h2 className="font-bold">Payroll analytics</h2><div className="mt-4 overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr><th>Period</th><th>Version</th><th>Status</th><th>Employees</th><th>Gross</th><th>Deductions</th><th>Net</th></tr></thead><tbody>{payrollRuns.map((run) => { const totals = run.items.reduce((value, item) => ({ gross: value.gross.add(item.grossEarnings), deductions: value.deductions.add(item.totalDeductions), net: value.net.add(item.netPay) }), { gross: new Prisma.Decimal(0), deductions: new Prisma.Decimal(0), net: new Prisma.Decimal(0) }); return <tr className="border-t" key={run.id}><td className="py-2">{run.period.name}</td><td>{run.version}</td><td>{run.status}</td><td>{run.items.length}</td><td>{totals.gross.toFixed(2)}</td><td>{totals.deductions.toFixed(2)}</td><td>{totals.net.toFixed(2)}</td></tr>; })}</tbody></table></div></section>}
    </div>
  </main>;
}
