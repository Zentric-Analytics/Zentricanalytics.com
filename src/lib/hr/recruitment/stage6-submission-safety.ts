export type Stage6EligibilityState = {
  status: string;
  expiresAt?: Date | null;
};

export function stage6EligibilityEvidenceMayBeSubmitted(
  requirement: Stage6EligibilityState | null | undefined,
  now = new Date(),
) {
  if (!requirement) return false;
  return requirement.status === "PENDING_SUBMISSION" || requirement.status === "REJECTED" ||
    (requirement.status === "VERIFIED" && Boolean(requirement.expiresAt && requirement.expiresAt <= now));
}

export type Stage6UploadCustody = {
  fileName?: string;
  kind?: string;
  storageKey: string;
  provider: string;
  storageBucket?: string | null;
  storageVersionId?: string | null;
  storageEtag?: string | null;
  checksum?: string | null;
};

export type Stage6CleanupOutcome = {
  attempted: number;
  deleted: number;
  preservedReferenced: number;
  referenceCheckFailed: number;
  deletionFailed: number;
  failedObjects: Stage6UploadCustody[];
  originalErrorName: string;
};

function errorName(error: unknown) {
  return error instanceof Error ? error.name : "UnknownError";
}

/**
 * Clean up only exact uploads that can be proven unreferenced. Per-object failures
 * are collected independently so one failed delete never hides the submission error
 * or prevents cleanup of the remaining exact versions.
 */
export async function cleanupStage6UploadsSafely(input: {
  uploads: Stage6UploadCustody[];
  originalError: unknown;
  hasCommittedReference: (upload: Stage6UploadCustody) => Promise<boolean>;
  deleteUpload: (upload: Stage6UploadCustody) => Promise<void>;
  recordOutcome: (outcome: Stage6CleanupOutcome) => Promise<void>;
  onAuditFailure?: (error: unknown) => void;
}) {
  const outcome: Stage6CleanupOutcome = {
    attempted: input.uploads.length,
    deleted: 0,
    preservedReferenced: 0,
    referenceCheckFailed: 0,
    deletionFailed: 0,
    failedObjects: [],
    originalErrorName: errorName(input.originalError),
  };

  await Promise.all(input.uploads.map(async (upload) => {
    let referenced: boolean;
    try {
      referenced = await input.hasCommittedReference(upload);
    } catch {
      outcome.referenceCheckFailed += 1;
      outcome.failedObjects.push(upload);
      return;
    }
    if (referenced) {
      outcome.preservedReferenced += 1;
      return;
    }
    try {
      await input.deleteUpload(upload);
      outcome.deleted += 1;
    } catch {
      outcome.deletionFailed += 1;
      outcome.failedObjects.push(upload);
    }
  }));

  try {
    await input.recordOutcome(outcome);
  } catch (error) {
    input.onAuditFailure?.(error);
  }
  return outcome;
}

export class Stage6SubmissionBlocked extends Error {
  constructor(readonly field: string, message: string) {
    super(message);
    this.name = "Stage6SubmissionBlocked";
  }
}
