import { Prisma } from "@prisma/client";
import type { ZodError } from "zod";

export type OrganizationFormState = { status: "idle" | "error" | "success"; message?: string; errors?: Record<string, string> };

export class OrganizationInputError extends Error {
  constructor(readonly field: string, message: string) {
    super(message);
  }
}

export function invalidForm(error: ZodError): OrganizationFormState {
  const errors: Record<string, string> = {};
  for (const issue of error.issues) {
    const field = String(issue.path[0] ?? "");
    if (field && !errors[field]) errors[field] = issue.message;
  }
  return { status: "error", message: "Review the highlighted fields. Your entries have been kept.", errors };
}

export function expectedFormFailure(error: unknown, conflicts: Record<string, string> = {}): OrganizationFormState {
  if (error instanceof OrganizationInputError) {
    return { status: "error", message: error.message, errors: { [error.field]: error.message } };
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    const target = error.meta?.target;
    if (error.code === "P2002" && Array.isArray(target)) {
      const field = Object.keys(conflicts).find(key => target.includes(key));
      if (field) return { status: "error", message: conflicts[field], errors: { [field]: conflicts[field] } };
    }
    if (error.code === "P2034") return { status: "error", message: "A concurrent change prevented the save. Review your entries and try again." };
  }
  throw error;
}

export async function submitOrganizationForm(
  formData: FormData,
  submit: (data: FormData) => Promise<void>,
  success: string,
  conflicts?: Record<string, string>,
): Promise<OrganizationFormState> {
  try {
    await submit(formData);
    return { status: "success", message: success };
  } catch (error) {
    if (error instanceof Error && error.name === "ZodError") return invalidForm(error as ZodError);
    return expectedFormFailure(error, conflicts);
  }
}
