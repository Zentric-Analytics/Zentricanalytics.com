-- Preserve historical evidence: existing rows retain NULL appendOrder.
-- Only newly appended events receive a database-generated ordering token.
CREATE SEQUENCE "HrLeaveTransition_appendOrder_seq";
ALTER TABLE "HrLeaveTransition" ADD COLUMN "appendOrder" BIGINT;
ALTER TABLE "HrLeaveTransition" ALTER COLUMN "appendOrder"
  SET DEFAULT nextval('"HrLeaveTransition_appendOrder_seq"'::regclass);
ALTER SEQUENCE "HrLeaveTransition_appendOrder_seq" OWNED BY "HrLeaveTransition"."appendOrder";
CREATE UNIQUE INDEX "HrLeaveTransition_appendOrder_key" ON "HrLeaveTransition"("appendOrder");
