// Earlier uploads have no submission link. Use the same fallback for display and submission.
export function replacementStage(document: {
  kind: string;
  applicantDocuments: { submission: { stageId: string } }[];
}) {
  const link = document.applicantDocuments[0];
  return link ? { id: link.submission.stageId } : { stageOrder: document.kind.startsWith("Stage 2 ") ? 2 : 6 };
}
