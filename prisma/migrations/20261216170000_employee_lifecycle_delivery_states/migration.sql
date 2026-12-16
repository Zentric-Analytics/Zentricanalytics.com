-- Isolated enum extension. Keep this migration limited to ALTER TYPE so
-- PostgreSQL commits the new labels before dependent migrations use them.
ALTER TYPE "HrOutboxStatus" ADD VALUE 'PROVIDER_ACCEPTED';
ALTER TYPE "HrOutboxStatus" ADD VALUE 'DELIVERY_UNCONFIRMED';
ALTER TYPE "HrOutboxStatus" ADD VALUE 'DELAYED';
ALTER TYPE "HrOutboxStatus" ADD VALUE 'BOUNCED';
ALTER TYPE "HrOutboxStatus" ADD VALUE 'PROVIDER_FAILED';
