export function verifyStagingMigrationCompatibility(prisma) {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const [shape] = await tx.$queryRaw`
      SELECT to_regclass('public."ContactRetentionPolicy"') IS NOT NULL AS "hasRetentionPolicies",
             EXISTS (SELECT 1 FROM public._prisma_migrations
               WHERE migration_name = '20261201000100_contact_governance'
                 AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS "createdRetentionPolicies",
             EXISTS (SELECT 1 FROM public._prisma_migrations
               WHERE migration_name = '20261201000300_contact_policy_jurisdiction_bounds'
                 AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS "updatedRetentionConstraint",
             EXISTS (SELECT 1 FROM public._prisma_migrations
               WHERE migration_name = '20261207160000_m2_screening_offer_exceptions'
                 AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS "replacedOfferIndex",
             to_regclass('public."HrRecruitmentOfferAcceptance_history_idx"') IS NOT NULL AS "hasOfferHistoryIndex",
             to_regclass('public."HrRecruitmentOfferAcceptance_offerId_key"') IS NOT NULL AS "hasOriginalOfferIndexObject",
             EXISTS (SELECT 1 FROM pg_index i
               JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
               WHERE i.indrelid = to_regclass('public."HrRecruitmentOfferAcceptance"')
                 AND i.indisunique AND i.indisvalid AND i.indisready AND i.indimmediate
                 AND i.indnkeyatts = 1 AND i.indpred IS NULL AND a.attname = 'offerVersionId') AS "hasOfferVersionUniqueness",
             EXISTS (SELECT 1 FROM pg_index i
               JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
               WHERE i.indexrelid = to_regclass('public."HrRecruitmentOfferAcceptance_offerId_key"')
                 AND i.indrelid = to_regclass('public."HrRecruitmentOfferAcceptance"')
                 AND i.indisunique AND i.indisvalid AND i.indisready AND i.indimmediate
                 AND i.indnkeyatts = 1 AND i.indpred IS NULL AND a.attname = 'offerId') AS "hasOriginalOfferIndex"`;
    if (shape.hasRetentionPolicies !== shape.createdRetentionPolicies) {
      throw new Error("Release staging retention catalog and ledger disagree.");
    }
    if (!shape.hasOfferVersionUniqueness || shape.hasOriginalOfferIndex === shape.replacedOfferIndex
      || shape.hasOriginalOfferIndexObject !== shape.hasOriginalOfferIndex
      || shape.hasOfferHistoryIndex !== shape.replacedOfferIndex) {
      throw new Error("Release staging offer acceptance indexes differ from the expected migration state.");
    }
    if (shape.hasRetentionPolicies && !shape.updatedRetentionConstraint) {
      const [policies] = await tx.$queryRaw`
        SELECT EXISTS (SELECT 1 FROM public."ContactRetentionPolicy" WHERE (
          months BETWEEN 1 AND 120 AND version > 0
          AND "jurisdictionCode" ~ '^[A-Z]{2}(-[A-Z0-9]{1,12})?$'
          AND "anchor" IN ('PURPOSE_COMPLETION', 'LATER_HANDLING')
          AND "qualifiedReviewedById" <> "independentApprovedById"
          AND ("jurisdictionCode" !~ '^NG($|-)' OR (months <= 6 AND "anchor" = 'PURPOSE_COMPLETION') OR "exceptionRef" IS NOT NULL)
        ) IS FALSE) AS "incompatible"`;
      if (policies.incompatible) throw new Error("Release staging retention policies conflict with the pending constraint.");
    }
  }, { isolationLevel: "RepeatableRead", timeout: 30_000 });
}

/** Read-only data and catalog gate for the exact 96→97 check-constraint migration. */
export function verifyStagingAuthenticationActivationCompatibility(prisma) {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const [shape] = await tx.$queryRaw`
      SELECT to_regclass('public."HrEmployeeStatusHistory"') IS NOT NULL AS "hasHistoryTable",
             EXISTS (
               SELECT 1 FROM pg_constraint c
               WHERE c.conrelid = to_regclass('public."HrEmployeeStatusHistory"')
                 AND c.conname = 'HrEmployeeStatusHistory_actor_source_check'
                 AND c.contype = 'c' AND c.convalidated
             ) AS "hasValidatedPriorConstraint",
             (
               SELECT pg_get_constraintdef(c.oid)
               FROM pg_constraint c
               WHERE c.conrelid = to_regclass('public."HrEmployeeStatusHistory"')
                 AND c.conname = 'HrEmployeeStatusHistory_actor_source_check'
                 AND c.contype = 'c' AND c.convalidated
             ) AS "priorConstraintDefinition",
             EXISTS (
               SELECT 1 FROM public."HrEmployeeStatusHistory" h
               WHERE NOT COALESCE(
                 (h."source" = 'USER' AND h."changedById" IS NOT NULL)
                 OR (h."source" = 'SCHEDULED_JOB' AND h."changedById" IS NULL)
                 OR (h."source" = 'AUTHENTICATION' AND h."changedById" IS NOT NULL),
                 false
               )
             ) AS "hasIncompatibleRows"`;
    const normalizedConstraint = String(shape.priorConstraintDefinition ?? "")
      .toUpperCase()
      .replaceAll(/::TEXT/g, "")
      .replaceAll(/[^A-Z0-9_='<>]/g, "");
    const expectedConstraint = "CHECKSOURCE='USER'ANDCHANGEDBYIDISNOTNULLORSOURCE='SCHEDULED_JOB'ANDCHANGEDBYIDISNULL";
    if (!shape.hasHistoryTable || !shape.hasValidatedPriorConstraint ||
        normalizedConstraint !== expectedConstraint || shape.hasIncompatibleRows) {
      throw new Error("Release staging authentication activation migration is incompatible with the current employee history schema or rows.");
    }
  }, { isolationLevel: "RepeatableRead", timeout: 30_000 });
}

// Record each owner-approved, rolling-compatible migration by its exact SQL digest.
// Existing migrations are already in the verified ledger and need no entry here.
const reviewedOnlineMigrations = Object.freeze({
  "20261212160000_contractual_offer_start": "0d24647f2eccf5637ee740372ae7aa9a68e3d36c013a721f9ae9fd18015ab127",
  "20261214120000_hr_organizational_foundation_and_stage8_reopen": "33b97d0f9c58af48238e6b44ac80868b80ac396b44535f876e86e2347161d8e3",
  "20261215100000_stage3_activity_publication": "f16633bda91fe4bf18f8beed0077fc1d17cb5fbb97bca544149f815aba941a2a",
  "20261215100000_stage3_instruction_draft": "d32f4bb410601006bf2ddc9ba683aa1548cfa411fe4006a96edf15ec0503640c",
  "20261216170000_employee_lifecycle_delivery_states": "31dc0b9b2cbf09c32267abd9725e393e4fe10c64d38a9faf8ea57173bbdbdb3e",
  "20261216170100_employee_lifecycle_delivery_evidence": "c4c23ad2d07b2ee38710b42c4483e4708cf61a9457127be0ada38822a2ef5b8d",
  "20261216170200_employee_personal_email_verification": "21905fec7a7fe2530b942ed892b0c235ecb8f48135cfcc0daac127c33d69a875",
  "20261217120000_employee_mailbox_credential_handoff": "f88a72554d8adb7610e9b31b0bd1e533827ec882ddc4462e474cd1e9ba2a9830",
});

export function assertStagingOnlineMigrations(pending, reviewed = reviewedOnlineMigrations) {
  for (const { name, checksum } of pending) {
    if (!Object.hasOwn(reviewed, name) || reviewed[name] !== checksum) {
      throw new Error(`Release staging migration ${name} requires a separate compatibility approval or migration operation.`);
    }
  }
}
