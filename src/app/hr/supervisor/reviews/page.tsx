import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/hr/permissions/authorize";
import { decideWorkflowStageAction } from "@/app/hr/admin/workflows/actions";
import { supervisedEmployeeIds } from "@/lib/hr/supervisors/scope";
import { forbidden } from "next/navigation";

export default async function AssignedWorkflowReviewsPage() {
  const auth = await requirePermission("workflow.task.complete");
  if (!auth.user.employee) forbidden();
  const organizationId = auth.user.organizationId;
  const employeeIds = await supervisedEmployeeIds(prisma, { organizationId, supervisorEmployeeId: auth.user.employee.id });
  const runs = await prisma.hrWorkflowStageRun.findMany({ where: { organizationId, status: "ACTIVE", approverUserIds: { has: auth.user.id }, instance: { organizationId, status: "ACTIVE" }, OR: [{ definitionStage: { assigneeType: { not: "SUPERVISOR" } } }, { instance: { subjectEmployeeId: { in: employeeIds } } }] }, include: { instance: { include: { definition: true } }, approvals: true }, orderBy: [{ dueAt: "asc" }, { createdAt: "asc" }] });
  return <main><h1 className="text-3xl font-bold">Assigned workflow approvals</h1><p className="mt-2 text-slate-600">Only active stages that explicitly resolved to your account are shown.</p><div className="mt-6 grid gap-4">{runs.length === 0 ? <div className="rounded-2xl bg-white p-6 text-slate-600">No workflow approval is waiting for you.</div> : runs.map((run) => <article className="rounded-2xl bg-white p-5" key={run.id}><h2 className="font-bold">{run.stageName}</h2><p className="text-sm text-slate-600">{run.instance.definition.name} · {run.instance.subjectType} {run.instance.subjectId} · {run.approvalMode} ({run.approvals.length}/{run.requiredApprovals}){run.dueAt ? ` · due ${run.dueAt.toLocaleString()}` : ""}</p><form action={decideWorkflowStageAction} className="mt-4 grid gap-3"><input type="hidden" name="stageRunId" value={run.id} /><select className="input" name="decision"><option>APPROVED</option><option>REJECTED</option></select><textarea className="input" name="reason" placeholder="Decision reason" required /><button className="btn btn-primary">Submit immutable decision</button></form></article>)}</div></main>;
}
