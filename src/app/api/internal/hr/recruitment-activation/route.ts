import { NextResponse } from "next/server";
import { authorizeInternalRequest } from "@/lib/hr/internal-auth";
import { dueRecruitmentActivations, runEmployeeActivation } from "@/lib/hr/recruitment/activation-runner";

export async function POST(request: Request) {
  if (!authorizeInternalRequest(request, process.env.RECRUITMENT_ACTIVATION_WORKER_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const candidates = await dueRecruitmentActivations();
  let activated = 0, blocked = 0, failed = 0, deferred = 0;
  for (const employee of candidates) {
    try {
      const result = await runEmployeeActivation({
        organizationId: employee.organizationId,
        employeeId: employee.id,
        source: "SCHEDULED_JOB",
      });
      if (result.status === "ACTIVATED") activated++;
      else if (result.status === "RETRY" || result.status === "BUSY") deferred++;
      else if (result.status !== "ALREADY_ACTIVE") blocked++;
    } catch {
      failed++;
    }
  }
  return NextResponse.json({
    inspected: candidates.length,
    activated, blocked, failed, deferred,
  });
}
