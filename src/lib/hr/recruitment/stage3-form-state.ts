import { stage3IncludesInterview, stage3InstructionSchema, type Stage3InstructionInput } from "@/lib/hiring";

export type Stage3Draft = {
  instructions: Stage3InstructionInput;
  version: number;
  revision: string;
};

export type Stage3FormState = {
  status: "idle" | "error" | "success";
  message?: string;
  errors?: Record<string, string>;
  revision?: string;
  draft?: Stage3Draft;
  notification?: string;
};

export function parseStage3DraftForm(data: FormData) {
  const interview = stage3IncludesInterview(String(data.get("screeningType")));
  const requiresUpload = data.get("requiresUpload") === "on";
  const parsed = stage3InstructionSchema.safeParse({
    ...Object.fromEntries(data),
    interviewMode: interview ? data.get("interviewMode") ?? "Not applicable" : "Not applicable",
    meetingLink: interview ? data.get("meetingLink") ?? "" : "",
    location: interview ? data.get("location") ?? "" : "",
    scheduledAt: interview ? data.get("scheduledAt") ?? "" : "",
    requiresCandidateResponse: data.get("requiresCandidateResponse") === "on",
    requiresUpload,
    allowedUploadNote: requiresUpload ? data.get("allowedUploadNote") ?? "" : "",
  });
  if (parsed.success) return { success: true as const, data: parsed.data };
  const errors: Record<string, string> = {};
  for (const issue of parsed.error.issues) errors[String(issue.path[0])] ??= issue.message;
  return { success: false as const, errors };
}
