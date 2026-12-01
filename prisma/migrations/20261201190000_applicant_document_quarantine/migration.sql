-- Additive custody only. Existing objects remain PENDING and are never auto-certified.
ALTER TABLE "UploadedDocument"
 ADD COLUMN "storageBucket" TEXT, ADD COLUMN "storageVersionId" TEXT, ADD COLUMN "storageEtag" TEXT,
 ADD COLUMN "checksum" TEXT, ADD COLUMN "scanStatus" TEXT NOT NULL DEFAULT 'PENDING',
 ADD COLUMN "scanCompletedAt" TIMESTAMP(3), ADD COLUMN "scanProvider" TEXT,
 ADD COLUMN "providerScanEventId" TEXT, ADD COLUMN "providerScanStatus" TEXT, ADD COLUMN "releasedAt" TIMESTAMP(3);
CREATE INDEX "UploadedDocument_storageBucket_storageKey_storageVersionId_idx" ON "UploadedDocument"("storageBucket", "storageKey", "storageVersionId");
ALTER TABLE "UploadedDocument" ADD CONSTRAINT "UploadedDocument_scan_release_check" CHECK ((
 "scanStatus" IN ('PENDING','CLEAN','QUARANTINED','FAILED') AND
 (("scanStatus" = 'CLEAN' AND "provider" = 'aws-s3' AND "storageKey" LIKE 'quarantine/%' AND
 "storageBucket" IS NOT NULL AND "storageVersionId" IS NOT NULL AND "storageVersionId" <> 'null' AND
 "storageEtag" IS NOT NULL AND "checksum" ~ '^[a-f0-9]{64}$' AND "scanProvider" = 'aws-guardduty-s3' AND
 "providerScanEventId" IS NOT NULL AND "providerScanStatus" = 'NO_THREATS_FOUND' AND "scanCompletedAt" IS NOT NULL AND "releasedAt" IS NOT NULL)
 OR ("scanStatus" <> 'CLEAN' AND "releasedAt" IS NULL))
) IS TRUE);
CREATE FUNCTION protect_applicant_document_custody() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF (to_jsonb(NEW) - ARRAY['scanStatus','scanCompletedAt','scanProvider','providerScanEventId','providerScanStatus','releasedAt']) IS DISTINCT FROM
    (to_jsonb(OLD) - ARRAY['scanStatus','scanCompletedAt','scanProvider','providerScanEventId','providerScanStatus','releasedAt']) THEN
   RAISE EXCEPTION 'Applicant document custody is immutable';
 END IF;
 IF OLD."scanStatus" <> 'PENDING' AND NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'Applicant document scan result is terminal'; END IF;
 RETURN NEW; END $$;
CREATE TRIGGER "UploadedDocument_custody_immutable" BEFORE UPDATE ON "UploadedDocument" FOR EACH ROW EXECUTE FUNCTION protect_applicant_document_custody();
