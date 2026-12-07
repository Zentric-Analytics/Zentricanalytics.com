import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/hr/permissions/authorize";
import { completeLifecycleTaskAction } from "@/app/hr/admin/lifecycle/actions";
import { requiredPreparationTaskWhere } from "@/lib/hr/auth/employment-access";
import { supervisedEmployeeIds } from "@/lib/hr/supervisors/scope";
import { forbidden } from "next/navigation";

export default async function EmployeeLifecycleTasksPage() {
  const auth = await requirePermission("workflow.task.complete", { allowEmployeePreparation: true });
  if (!auth.user.employee) forbidden();
  const preparing = auth.accessMode === "preparation";
  const organizationId = auth.user.organizationId;
  const employeeIds = preparing ? [] : await supervisedEmployeeIds(prisma, { organizationId, supervisorEmployeeId: auth.user.employee.id });
  const where = preparing
    ? requiredPreparationTaskWhere({ organizationId, employeeId: auth.user.employee.id, userId: auth.user.id })
    : { organizationId, assignedUserId: auth.user.id, instance: { organizationId, status: "ACTIVE" as const }, OR: [
      { ownerType: { not: "SUPERVISOR" as const } }, { instance: { employeeId: { in: employeeIds } } },
    ] };
  const tasks = await prisma.hrLifecycleTask.findMany({ where, include: { instance: { include: { template: true } } }, orderBy: [{ status: "asc" }, { dueAt: "asc" }] });
  return <main><h1 className="text-3xl font-bold">{preparing ? "Required onboarding" : "My lifecycle tasks"}</h1><p className="mt-2 text-slate-600">{preparing ? "Complete the tasks assigned to you. Employee self-service becomes available after your employment is activated." : "Your assigned onboarding and offboarding responsibilities."}</p><div className="mt-6 grid gap-4">{tasks.length === 0 ? <div className="rounded-2xl bg-white p-6 text-slate-600">No active tasks are assigned to you.</div> : tasks.map((task) => <article className="rounded-2xl bg-white p-5" key={task.id}><div className="flex justify-between gap-4"><div><h2 className="font-bold">{task.title}</h2><p className="text-sm text-slate-600">{task.instance.type} · due {task.dueAt.toLocaleDateString()}</p></div><span className="text-xs font-semibold">{task.status}</span></div>{task.instructions && <p className="mt-3 text-sm">{task.instructions}</p>}{["PENDING", "IN_PROGRESS"].includes(task.status) && <form action={completeLifecycleTaskAction} className="mt-4 grid gap-3"><input type="hidden" name="taskId" value={task.id} /><textarea className="input" name="completionNotes" placeholder="What was completed?" required /><input className="input" name="evidenceReference" placeholder="Evidence reference (optional)" /><button className="btn btn-primary">Mark complete</button></form>}{task.status === "BLOCKED" && <p className="mt-3 text-sm text-amber-700">Waiting for prerequisite tasks: {task.predecessorKeys.join(", ")}</p>}{task.completionNotes && <p className="mt-3 text-sm">Completed: {task.completionNotes}</p>}</article>)}</div></main>;
}
