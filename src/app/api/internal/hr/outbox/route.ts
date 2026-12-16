import { NextResponse } from "next/server";
import { authorizeInternalRequest } from "@/lib/hr/internal-auth";
import { processHrOutbox } from "@/lib/hr/notifications/worker";
import { dueRecruitmentActivations, runEmployeeActivation } from "@/lib/hr/recruitment/activation-runner";

export async function POST(request: Request) {
  if (!authorizeInternalRequest(request, process.env.EMAIL_WORKER_SECRET)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const outcomes = await processHrOutbox(25);
  const activations: Record<string, number> = {};
  for (const candidate of await dueRecruitmentActivations()) {
    try {
      const result = await runEmployeeActivation({ organizationId: candidate.organizationId, employeeId: candidate.id, source: "SCHEDULED_JOB" });
      const key = result.reasonCode ?? result.status;
      activations[key] = (activations[key] ?? 0) + 1;
    } catch {
      activations.SCHEDULER_ERROR = (activations.SCHEDULER_ERROR ?? 0) + 1;
    }
  }
  return NextResponse.json({ ...outcomes, activations }, { headers: { "Cache-Control": "no-store" } });
}
