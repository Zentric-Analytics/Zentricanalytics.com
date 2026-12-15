-- No backfill. Existing HiringStage metadata remains the published record.
CREATE TABLE "Stage3InstructionDraft" (
    "stageId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "baseRevision" TEXT NOT NULL,
    "instructions" JSONB NOT NULL,
    "updatedByUserId" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Stage3InstructionDraft_pkey" PRIMARY KEY ("stageId"),
    CONSTRAINT "Stage3InstructionDraft_stageId_fkey" FOREIGN KEY ("stageId")
        REFERENCES "HiringStage"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
