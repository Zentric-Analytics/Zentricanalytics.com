type ReviewApplication = {
  currentStageOrder: number;
  status: string;
  recruitmentStatus?: string | null;
  deletedAt?: Date | null;
};

export function isCurrentRecruitmentStage(app: ReviewApplication, stage: number) {
  return app.currentStageOrder === stage && !app.deletedAt &&
    !["Rejected", "Withdrawn", "Hired"].includes(app.status) &&
    !["REJECTED", "WITHDRAWN", "ON_HOLD"].includes(app.recruitmentStatus ?? "");
}

export function stageReviewAvailability(input: {
  application: ReviewApplication;
  stage: number;
  status?: string;
  submitted: boolean;
  screeningNeedsSubmission?: boolean;
  screeningOutstanding?: boolean;
  screeningDraftPending?: boolean;
}) {
  const { application, stage, status, submitted, screeningNeedsSubmission, screeningOutstanding } = input;
  if (!isCurrentRecruitmentStage(application, stage) || !status ||
      ["Locked", "Approved", "Completed", "Rejected"].includes(status)) return "read-only";
  if (stage === 3) {
    if (status === "Correction Requested" || (screeningNeedsSubmission && !submitted)) return "waiting-for-submission";
    if (screeningOutstanding) return "screening-outstanding";
    if (input.screeningDraftPending) return "draft-pending";
    return "ready";
  }
  if (stage === 8) return ["Available", "Correction Requested"].includes(status) ? "ready" : "read-only";
  return submitted && ["Under Review", "Submitted"].includes(status) ? "ready" : "waiting-for-submission";
}
