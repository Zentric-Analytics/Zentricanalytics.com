import Link from "next/link";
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
  const recruitmentGroups =
    canHr ? await prisma.jobApplication.groupBy({ by: ["status"], where: { organizationId, deletedAt: null, createdAt: { gte: period.startsAt, lt: period.endsAt } }, _count: { _all: true } }) : [];
  return <main><div className="hr-page-heading"><div><h1 className="hr-page-title">Reports & Analytics</h1><p className="hr-page-subtitle">Tenant-scoped live metrics for {now.getUTCFullYear()}. Protected modules appear only when your permissions allow them.</p></div>{auth.permissions.has("report.export") && <details className="hr-export-menu"><summary className="btn btn-primary"><Download size={16}/> Export reports</summary><div>
    {canHr && <><Link className="btn btn-secondary" href="/api/hr/reports/recruitment">Hiring pipeline CSV</Link><Link className="btn btn-secondary" href="/api/hr/reports/employees">Employees CSV</Link></>}
    {auth.permissions.has("audit.read") && <Link className="btn btn-secondary" href="/api/hr/reports/audit">Audit CSV</Link>}
  </div></details>}</div>
    <div className="hr-report-grid">
      {canHr && <section className="rounded-2xl bg-white p-5"><h2 className="font-bold">Hiring pipeline</h2><table className="mt-4 w-full text-left text-sm"><thead><tr><th>Status</th><th>Applications</th></tr></thead><tbody>{recruitmentGroups.map((group) => <tr className="border-t" key={group.status}><td className="py-2">{group.status}</td><td>{group._count._all}</td></tr>)}</tbody></table></section>}
    </div>
  </main>;
}
