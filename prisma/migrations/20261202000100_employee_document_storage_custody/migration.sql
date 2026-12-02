-- Add an independent custody guard for columns introduced after the original
-- document-version trigger. No historical values or scan outcomes are rewritten.
CREATE FUNCTION hr_protect_document_storage_custody() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW."storageBucket", NEW."storageVersionId", NEW."storageEtag", NEW."scanRequestedAt")
     IS DISTINCT FROM
     ROW(OLD."storageBucket", OLD."storageVersionId", OLD."storageEtag", OLD."scanRequestedAt") THEN
    RAISE EXCEPTION 'Employee document storage custody is immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "HrEmployeeDocumentVersion_storage_custody_immutable"
BEFORE UPDATE ON "HrEmployeeDocumentVersion"
FOR EACH ROW EXECUTE FUNCTION hr_protect_document_storage_custody();
