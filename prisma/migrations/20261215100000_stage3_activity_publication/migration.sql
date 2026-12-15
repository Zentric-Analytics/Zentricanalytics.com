-- Existing activities were independently visible in the portal. Only activities
-- created as part of new Stage 3 preparation wait for publication.
ALTER TABLE "HrInterview" ADD COLUMN "awaitingStage3Release" BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE "HrAssessment" ADD COLUMN "awaitingStage3Release" BOOLEAN NOT NULL DEFAULT FALSE;
