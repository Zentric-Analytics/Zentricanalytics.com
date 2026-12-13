BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '90s';

-- Require the verified reset before any historical physical table can be removed.
DO $purge$
DECLARE
    relation_name text;
    has_rows boolean;
    guarded_relations constant text[] := ARRAY[
        'public."HrAsset"',
        'public."HrAssetAssignment"',
        'public."HrAttendanceDay"',
        'public."HrAttendanceInterpretation"',
        'public."HrAttendancePeriod"',
        'public."HrAuthoritativeTimeEntry"',
        'public."HrBonusAward"',
        'public."HrBonusProgram"',
        'public."HrBonusProgramVersion"',
        'public."HrBusinessUnit"',
        'public."HrCalibrationDecision"',
        'public."HrCalibrationGrant"',
        'public."HrCalibrationSession"',
        'public."HrCareerInterest"',
        'public."HrCareerTrack"',
        'public."HrClockSession"',
        'public."HrCompBand"',
        'public."HrCompBandVersion"',
        'public."HrCompBenchmarkSnapshot"',
        'public."HrCompBudget"',
        'public."HrCompBudgetEntry"',
        'public."HrCompCalibrationDecision"',
        'public."HrCompCycle"',
        'public."HrCompCyclePopulation"',
        'public."HrCompDecision"',
        'public."HrCompException"',
        'public."HrCompJobRun"',
        'public."HrCompMarket"',
        'public."HrCompMarketVersion"',
        'public."HrCompPolicy"',
        'public."HrCompPolicyVersion"',
        'public."HrCompRecommendation"',
        'public."HrCompRetroactiveSignal"',
        'public."HrCompStatement"',
        'public."HrCompanyLevel"',
        'public."HrCompanyLevelVersion"',
        'public."HrCompensationRecord"',
        'public."HrCompetency"',
        'public."HrCompetencyExpectation"',
        'public."HrCompetencyVersion"',
        'public."HrCostCenter"',
        'public."HrDepartment"',
        'public."HrDepartmentHiringTeamDefault"',
        'public."HrDevelopmentAction"',
        'public."HrDevelopmentPlan"',
        'public."HrDevelopmentPlanVersion"',
        'public."HrDivision"',
        'public."HrEmployeeAssignment"',
        'public."HrEmployeeBankAccount"',
        'public."HrEmployeeCompensation"',
        'public."HrEmployeeLeavePolicy"',
        'public."HrEmployeeMailboxPolicy"',
        'public."HrEmployeeMailboxProof"',
        'public."HrEmployeePayrollComponent"',
        'public."HrEmployeeProvisioningDraft"',
        'public."HrEmployeeTaxProfile"',
        'public."HrEmploymentContract"',
        'public."HrEmploymentContractVersion"',
        'public."HrEmploymentStartPolicy"',
        'public."HrFinalHiringDelegate"',
        'public."HrGoalMilestone"',
        'public."HrGoalProgress"',
        'public."HrGrade"',
        'public."HrHolidayCalendar"',
        'public."HrHolidayCalendarAssignment"',
        'public."HrHolidayCalendarVersion"',
        'public."HrHolidayOccurrence"',
        'public."HrJobFamily"',
        'public."HrJobFunction"',
        'public."HrJobProfile"',
        'public."HrJobProfileVersion"',
        'public."HrLeaveAccount"',
        'public."HrLeaveAccountPeriod"',
        'public."HrLeaveApproval"',
        'public."HrLeaveAttachment"',
        'public."HrLeaveBalance"',
        'public."HrLeaveDelegation"',
        'public."HrLeaveEvidence"',
        'public."HrLeaveJobRun"',
        'public."HrLeaveLedger"',
        'public."HrLeaveLedgerEntry"',
        'public."HrLeaveLongAbsence"',
        'public."HrLeavePolicy"',
        'public."HrLeavePolicyApplicability"',
        'public."HrLeaveRequest"',
        'public."HrLeaveRequestSegment"',
        'public."HrLeaveRequestVersion"',
        'public."HrLeaveTransition"',
        'public."HrLeaveType"',
        'public."HrLegalEntity"',
        'public."HrLifecycleInstance"',
        'public."HrLifecycleTask"',
        'public."HrLifecycleTemplate"',
        'public."HrLifecycleTemplateTask"',
        'public."HrLocation"',
        'public."HrOrganizationChange"',
        'public."HrOrganizationImportBatch"',
        'public."HrOrganizationImportRow"',
        'public."HrOrganizationStructureRevision"',
        'public."HrPayrollAdjustment"',
        'public."HrPayrollAnnualizationRuleVersion"',
        'public."HrPayrollApproval"',
        'public."HrPayrollAuthoritativeResult"',
        'public."HrPayrollAuthoritativeRun"',
        'public."HrPayrollBikEvidenceVersion"',
        'public."HrPayrollCalculationAttempt"',
        'public."HrPayrollCalendarPeriod"',
        'public."HrPayrollCapabilityAssignment"',
        'public."HrPayrollCertificationIssue"',
        'public."HrPayrollCompHandoff"',
        'public."HrPayrollComplianceException"',
        'public."HrPayrollComplianceExceptionEvent"',
        'public."HrPayrollComponent"',
        'public."HrPayrollDeductionDefinition"',
        'public."HrPayrollEarningDefinition"',
        'public."HrPayrollEmployeeDeductionElection"',
        'public."HrPayrollEmployeeRtaProfileVersion"',
        'public."HrPayrollEmployerContributionDefinition"',
        'public."HrPayrollExport"',
        'public."HrPayrollInputSnapshot"',
        'public."HrPayrollItem"',
        'public."HrPayrollItemComponent"',
        'public."HrPayrollJournalBatch"',
        'public."HrPayrollJournalLine"',
        'public."HrPayrollJurisdiction"',
        'public."HrPayrollJurisdictionVersion"',
        'public."HrPayrollManualAdjustment"',
        'public."HrPayrollPayGroup"',
        'public."HrPayrollPaymentBatch"',
        'public."HrPayrollPaymentDestinationVersion"',
        'public."HrPayrollPaymentInstruction"',
        'public."HrPayrollPayslipVersion"',
        'public."HrPayrollPensionProfileVersion"',
        'public."HrPayrollPeriod"',
        'public."HrPayrollPopulationPartition"',
        'public."HrPayrollPriorEmployerYtdVersion"',
        'public."HrPayrollReconciliation"',
        'public."HrPayrollRegulatoryChange"',
        'public."HrPayrollRegulatoryEvidence"',
        'public."HrPayrollRegulatorySource"',
        'public."HrPayrollRemittanceBatch"',
        'public."HrPayrollRemittanceLine"',
        'public."HrPayrollResultLine"',
        'public."HrPayrollRetentionPolicyVersion"',
        'public."HrPayrollRetroImpact"',
        'public."HrPayrollRetroTrigger"',
        'public."HrPayrollRiskFinding"',
        'public."HrPayrollRun"',
        'public."HrPayrollRunApproval"',
        'public."HrPayrollStatutoryAmendment"',
        'public."HrPayrollStatutoryApplicabilityVersion"',
        'public."HrPayrollStatutoryLiability"',
        'public."HrPayrollTaxReliefClaimVersion"',
        'public."HrPayrollTaxableBaseDefinition"',
        'public."HrPayrollYtdLedgerEntry"',
        'public."HrPayslip"',
        'public."HrPerformanceCheckIn"',
        'public."HrPerformanceCycle"',
        'public."HrPerformanceEvidence"',
        'public."HrPerformanceFeedback"',
        'public."HrPerformanceGoal"',
        'public."HrPerformanceGoalVersion"',
        'public."HrPerformanceJobRun"',
        'public."HrPerformanceReview"',
        'public."HrPerformanceReviewSubmission"',
        'public."HrPerson"',
        'public."HrPosition"',
        'public."HrPositionApproval"',
        'public."HrProbationCase"',
        'public."HrProbationReview"',
        'public."HrProfileChangeRequest"',
        'public."HrPromotionCase"',
        'public."HrPromotionDecision"',
        'public."HrPromotionReadinessAssessment"',
        'public."HrPublicHoliday"',
        'public."HrRatingScale"',
        'public."HrRatingScaleItem"',
        'public."HrRatingScaleVersion"',
        'public."HrRecruitmentRoutingRule"',
        'public."HrRecruitmentVerificationPolicy"',
        'public."HrReviewTemplate"',
        'public."HrReviewTemplateVersion"',
        'public."HrSalaryRecord"',
        'public."HrScheduleInterval"',
        'public."HrSeparationCase"',
        'public."HrShiftAssignment"',
        'public."HrShiftTemplate"',
        'public."HrShiftTemplateVersion"',
        'public."HrSupervisorAssignment"',
        'public."HrSystemAccessAssignment"',
        'public."HrTeam"',
        'public."HrTimeCorrection"',
        'public."HrTimeEvent"',
        'public."HrTimePolicy"',
        'public."HrTimePolicyApplicability"',
        'public."HrTimePolicyAssignment"',
        'public."HrTimePolicyVersion"',
        'public."HrTimeWorkerRun"',
        'public."HrTimesheet"',
        'public."HrTimesheetVersion"',
        'public."HrWorkRelationship"',
        'public."HrWorkSchedule"',
        'public."HrWorkScheduleAssignment"',
        'public."HrWorkScheduleVersion"',
        'public."HrWorkflowApproval"',
        'public."HrWorkflowDefinition"',
        'public."HrWorkflowDefinitionStage"',
        'public."HrWorkflowInstance"',
        'public."HrWorkflowStageRun"',
        'public."HrWorkforceEvent"',
        'public."HrWorkforceEventExecutionAttempt"',
        'public."HrWorkforceEventVersion"',
        'public."JobApplication"',
        'public."HrEmployee"',
        'public."HrVacancy"',
        'public."HrRecruitmentOfferVersion"',
        'public."HrRecruitmentEvidenceDecision"',
        'public."HrFinalHiringDecision"',
        'public."HrPreHireConversion"'
    ];
BEGIN
    EXECUTE 'LOCK TABLE ' || array_to_string(guarded_relations, ', ') || ' IN ACCESS EXCLUSIVE MODE';
    FOREACH relation_name IN ARRAY guarded_relations LOOP
        EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s)', relation_name::regclass) INTO has_rows;
        IF has_rows THEN
            RAISE EXCEPTION 'Retired schema purge requires an empty % after the verified operational reset', relation_name;
        END IF;
    END LOOP;
END $purge$;

-- The guarded staging release accepts one historical organization variant.
-- Authenticate its exact catalog before dropping the evidence it depends on.
DO $organization_variant$
DECLARE
    prior_fingerprint text;
BEGIN
    IF EXISTS (
        SELECT 1 FROM public."_prisma_migrations"
        WHERE migration_name = '20260730110000_hrms_organization_management'
          AND checksum = '3affd6eafb43dfcdf8eb3e41ea67330dd233b0a83a27c0e3656e8702de991fcb'
          AND finished_at IS NOT NULL AND rolled_back_at IS NULL
    ) THEN
        WITH tables(name) AS (
          VALUES ('HrOrganizationImportBatch'), ('HrOrganizationImportRow'), ('HrOrganizationStructureRevision')
        ), shape AS (
          SELECT table_name AS tbl, 'column' AS kind, ordinal_position::text AS key,
                 jsonb_build_array(column_name, data_type, is_nullable, column_default, datetime_precision)::text AS definition
          FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN (SELECT name FROM tables)
          UNION ALL
          SELECT c.relname, 'constraint', con.conname,
                 jsonb_build_array(con.convalidated, pg_get_constraintdef(con.oid))::text
          FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid
          WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN (SELECT name FROM tables) AND con.contype <> 'n'
          UNION ALL
          SELECT c.relname, 'index', ci.relname,
                 jsonb_build_array(i.indisvalid, i.indisready, pg_get_indexdef(ci.oid))::text
          FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_class ci ON ci.oid = i.indexrelid
          WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN (SELECT name FROM tables)
        )
        SELECT encode(sha256(convert_to(jsonb_agg(to_jsonb(shape)
          ORDER BY tbl COLLATE "C", kind COLLATE "C", key COLLATE "C")::text, 'UTF8')), 'hex')
        INTO prior_fingerprint
        FROM shape;
        IF prior_fingerprint IS DISTINCT FROM '03af544db91a3af2cb37f24ab48d0401dfc853128666a8d0ea474b08d2036f94' THEN
            RAISE EXCEPTION 'Historical staging organization catalog does not match the reviewed fingerprint';
        END IF;
    END IF;
END $organization_variant$;

ALTER TABLE public."HrVacancy" DROP CONSTRAINT "HrVacancy_routing_shape_check";
ALTER TABLE public."HrRecruitmentOfferVersion" DROP CONSTRAINT "HrRecruitmentOfferVersion_start_snapshot_check";
ALTER TABLE public."HrPreHireConversion" DROP CONSTRAINT "HrPreHireConversion_paired_decisions_check";
ALTER TABLE public."HrFinalHiringDecision" DROP CONSTRAINT "HrFinalHiringDecision_type_check";
ALTER TABLE public."HrRecruitmentEvidenceDecision" DROP CONSTRAINT "HrRecruitmentEvidenceDecision_reference_check";

ALTER TABLE public."HrEmployee" DROP COLUMN "personId" RESTRICT;
ALTER TABLE public."HrEmployee" DROP COLUMN "probationEndDate" RESTRICT;
ALTER TABLE public."HrEmployee" DROP COLUMN "confirmationDate" RESTRICT;
ALTER TABLE public."HrEmployee" DROP COLUMN "noticePeriodStartDate" RESTRICT;
ALTER TABLE public."HrHiringTeam" DROP COLUMN "departmentId" RESTRICT;
ALTER TABLE public."HrVacancy" DROP COLUMN "departmentId" RESTRICT;
ALTER TABLE public."HrVacancy" DROP COLUMN "historicalDepartmentLabel" RESTRICT;
ALTER TABLE public."HrVacancy" DROP COLUMN "legalEntityId" RESTRICT;
ALTER TABLE public."HrVacancy" DROP COLUMN "locationId" RESTRICT;
ALTER TABLE public."HrVacancy" DROP COLUMN "gradeId" RESTRICT;
ALTER TABLE public."HrRecruitmentOfferVersion" DROP COLUMN "positionId" RESTRICT;
ALTER TABLE public."HrRecruitmentOfferVersion" DROP COLUMN "departmentId" RESTRICT;
ALTER TABLE public."HrRecruitmentOfferVersion" DROP COLUMN "managerId" RESTRICT;
ALTER TABLE public."HrRecruitmentOfferVersion" DROP COLUMN "legalEntityId" RESTRICT;
ALTER TABLE public."HrRecruitmentOfferVersion" DROP COLUMN "gradeId" RESTRICT;
ALTER TABLE public."HrRecruitmentOfferVersion" DROP COLUMN "startWorksiteId" RESTRICT;
ALTER TABLE public."HrRecruitmentOfferVersion" DROP COLUMN "startPolicyId" RESTRICT;
ALTER TABLE public."HrRecruitmentOfferVersion" DROP COLUMN "startLateMode" RESTRICT;
ALTER TABLE public."HrRecruitmentOfferVersion" DROP COLUMN "startGraceMinutes" RESTRICT;
ALTER TABLE public."HrPreHireConversion" DROP COLUMN "lifecycleInstanceId" RESTRICT;
ALTER TABLE public."HrPreHireConversion" DROP COLUMN "companyApprovalId" RESTRICT;
ALTER TABLE public."HrFinalHiringDecision" DROP COLUMN "ownerRevision" RESTRICT;
ALTER TABLE public."HrFinalHiringDecision" DROP COLUMN "delegationId" RESTRICT;
ALTER TABLE public."HrRecruitmentEvidenceDecision" DROP COLUMN "policyId" RESTRICT;
ALTER TABLE public."HrRecruitmentEvidenceDecision" DROP COLUMN "submissionId" RESTRICT;
ALTER TABLE public."HrRecruitmentEvidenceDecision" DROP COLUMN "stageApprovalId" RESTRICT;

DROP TABLE
    public."HrAsset",
    public."HrAssetAssignment",
    public."HrAttendanceDay",
    public."HrAttendanceInterpretation",
    public."HrAttendancePeriod",
    public."HrAuthoritativeTimeEntry",
    public."HrBonusAward",
    public."HrBonusProgram",
    public."HrBonusProgramVersion",
    public."HrBusinessUnit",
    public."HrCalibrationDecision",
    public."HrCalibrationGrant",
    public."HrCalibrationSession",
    public."HrCareerInterest",
    public."HrCareerTrack",
    public."HrClockSession",
    public."HrCompBand",
    public."HrCompBandVersion",
    public."HrCompBenchmarkSnapshot",
    public."HrCompBudget",
    public."HrCompBudgetEntry",
    public."HrCompCalibrationDecision",
    public."HrCompCycle",
    public."HrCompCyclePopulation",
    public."HrCompDecision",
    public."HrCompException",
    public."HrCompJobRun",
    public."HrCompMarket",
    public."HrCompMarketVersion",
    public."HrCompPolicy",
    public."HrCompPolicyVersion",
    public."HrCompRecommendation",
    public."HrCompRetroactiveSignal",
    public."HrCompStatement",
    public."HrCompanyLevel",
    public."HrCompanyLevelVersion",
    public."HrCompensationRecord",
    public."HrCompetency",
    public."HrCompetencyExpectation",
    public."HrCompetencyVersion",
    public."HrCostCenter",
    public."HrDepartment",
    public."HrDepartmentHiringTeamDefault",
    public."HrDevelopmentAction",
    public."HrDevelopmentPlan",
    public."HrDevelopmentPlanVersion",
    public."HrDivision",
    public."HrEmployeeAssignment",
    public."HrEmployeeBankAccount",
    public."HrEmployeeCompensation",
    public."HrEmployeeLeavePolicy",
    public."HrEmployeeMailboxPolicy",
    public."HrEmployeeMailboxProof",
    public."HrEmployeePayrollComponent",
    public."HrEmployeeProvisioningDraft",
    public."HrEmployeeTaxProfile",
    public."HrEmploymentContract",
    public."HrEmploymentContractVersion",
    public."HrEmploymentStartPolicy",
    public."HrFinalHiringDelegate",
    public."HrGoalMilestone",
    public."HrGoalProgress",
    public."HrGrade",
    public."HrHolidayCalendar",
    public."HrHolidayCalendarAssignment",
    public."HrHolidayCalendarVersion",
    public."HrHolidayOccurrence",
    public."HrJobFamily",
    public."HrJobFunction",
    public."HrJobProfile",
    public."HrJobProfileVersion",
    public."HrLeaveAccount",
    public."HrLeaveAccountPeriod",
    public."HrLeaveApproval",
    public."HrLeaveAttachment",
    public."HrLeaveBalance",
    public."HrLeaveDelegation",
    public."HrLeaveEvidence",
    public."HrLeaveJobRun",
    public."HrLeaveLedger",
    public."HrLeaveLedgerEntry",
    public."HrLeaveLongAbsence",
    public."HrLeavePolicy",
    public."HrLeavePolicyApplicability",
    public."HrLeaveRequest",
    public."HrLeaveRequestSegment",
    public."HrLeaveRequestVersion",
    public."HrLeaveTransition",
    public."HrLeaveType",
    public."HrLegalEntity",
    public."HrLifecycleInstance",
    public."HrLifecycleTask",
    public."HrLifecycleTemplate",
    public."HrLifecycleTemplateTask",
    public."HrLocation",
    public."HrOrganizationChange",
    public."HrOrganizationImportBatch",
    public."HrOrganizationImportRow",
    public."HrOrganizationStructureRevision",
    public."HrPayrollAdjustment",
    public."HrPayrollAnnualizationRuleVersion",
    public."HrPayrollApproval",
    public."HrPayrollAuthoritativeResult",
    public."HrPayrollAuthoritativeRun",
    public."HrPayrollBikEvidenceVersion",
    public."HrPayrollCalculationAttempt",
    public."HrPayrollCalendarPeriod",
    public."HrPayrollCapabilityAssignment",
    public."HrPayrollCertificationIssue",
    public."HrPayrollCompHandoff",
    public."HrPayrollComplianceException",
    public."HrPayrollComplianceExceptionEvent",
    public."HrPayrollComponent",
    public."HrPayrollDeductionDefinition",
    public."HrPayrollEarningDefinition",
    public."HrPayrollEmployeeDeductionElection",
    public."HrPayrollEmployeeRtaProfileVersion",
    public."HrPayrollEmployerContributionDefinition",
    public."HrPayrollExport",
    public."HrPayrollInputSnapshot",
    public."HrPayrollItem",
    public."HrPayrollItemComponent",
    public."HrPayrollJournalBatch",
    public."HrPayrollJournalLine",
    public."HrPayrollJurisdiction",
    public."HrPayrollJurisdictionVersion",
    public."HrPayrollManualAdjustment",
    public."HrPayrollPayGroup",
    public."HrPayrollPaymentBatch",
    public."HrPayrollPaymentDestinationVersion",
    public."HrPayrollPaymentInstruction",
    public."HrPayrollPayslipVersion",
    public."HrPayrollPensionProfileVersion",
    public."HrPayrollPeriod",
    public."HrPayrollPopulationPartition",
    public."HrPayrollPriorEmployerYtdVersion",
    public."HrPayrollReconciliation",
    public."HrPayrollRegulatoryChange",
    public."HrPayrollRegulatoryEvidence",
    public."HrPayrollRegulatorySource",
    public."HrPayrollRemittanceBatch",
    public."HrPayrollRemittanceLine",
    public."HrPayrollResultLine",
    public."HrPayrollRetentionPolicyVersion",
    public."HrPayrollRetroImpact",
    public."HrPayrollRetroTrigger",
    public."HrPayrollRiskFinding",
    public."HrPayrollRun",
    public."HrPayrollRunApproval",
    public."HrPayrollStatutoryAmendment",
    public."HrPayrollStatutoryApplicabilityVersion",
    public."HrPayrollStatutoryLiability",
    public."HrPayrollTaxReliefClaimVersion",
    public."HrPayrollTaxableBaseDefinition",
    public."HrPayrollYtdLedgerEntry",
    public."HrPayslip",
    public."HrPerformanceCheckIn",
    public."HrPerformanceCycle",
    public."HrPerformanceEvidence",
    public."HrPerformanceFeedback",
    public."HrPerformanceGoal",
    public."HrPerformanceGoalVersion",
    public."HrPerformanceJobRun",
    public."HrPerformanceReview",
    public."HrPerformanceReviewSubmission",
    public."HrPerson",
    public."HrPosition",
    public."HrPositionApproval",
    public."HrProbationCase",
    public."HrProbationReview",
    public."HrProfileChangeRequest",
    public."HrPromotionCase",
    public."HrPromotionDecision",
    public."HrPromotionReadinessAssessment",
    public."HrPublicHoliday",
    public."HrRatingScale",
    public."HrRatingScaleItem",
    public."HrRatingScaleVersion",
    public."HrRecruitmentRoutingRule",
    public."HrRecruitmentVerificationPolicy",
    public."HrReviewTemplate",
    public."HrReviewTemplateVersion",
    public."HrSalaryRecord",
    public."HrScheduleInterval",
    public."HrSeparationCase",
    public."HrShiftAssignment",
    public."HrShiftTemplate",
    public."HrShiftTemplateVersion",
    public."HrSupervisorAssignment",
    public."HrSystemAccessAssignment",
    public."HrTeam",
    public."HrTimeCorrection",
    public."HrTimeEvent",
    public."HrTimePolicy",
    public."HrTimePolicyApplicability",
    public."HrTimePolicyAssignment",
    public."HrTimePolicyVersion",
    public."HrTimeWorkerRun",
    public."HrTimesheet",
    public."HrTimesheetVersion",
    public."HrWorkRelationship",
    public."HrWorkSchedule",
    public."HrWorkScheduleAssignment",
    public."HrWorkScheduleVersion",
    public."HrWorkflowApproval",
    public."HrWorkflowDefinition",
    public."HrWorkflowDefinitionStage",
    public."HrWorkflowInstance",
    public."HrWorkflowStageRun",
    public."HrWorkforceEvent",
    public."HrWorkforceEventExecutionAttempt",
    public."HrWorkforceEventVersion"
RESTRICT;

DROP FUNCTION public.hr_comp_protect_immutable() RESTRICT;
DROP FUNCTION public.hr_payroll_reject_evidence_mutation() RESTRICT;
DROP FUNCTION public.hr_prevent_lifecycle_delete() RESTRICT;
DROP FUNCTION public.hr_prevent_lifecycle_template_mutation() RESTRICT;
DROP FUNCTION public.hr_prevent_workflow_definition_mutation() RESTRICT;
DROP FUNCTION public.hr_prevent_workflow_history_mutation() RESTRICT;
DROP FUNCTION public.hr_promotion_decision_immutable() RESTRICT;
DROP FUNCTION public.hr_protect_approved_salary() RESTRICT;
DROP FUNCTION public.hr_protect_asset_assignment() RESTRICT;
DROP FUNCTION public.hr_protect_payroll_item_snapshot() RESTRICT;
DROP FUNCTION public.hr_unit5_immutable_row() RESTRICT;
DROP FUNCTION public.hr_unit9_finalized_result_immutable() RESTRICT;
DROP FUNCTION public.hr_unit9_reject_mutation() RESTRICT;

DROP TYPE public."HrAssetAssignmentStatus" RESTRICT;
DROP TYPE public."HrAssetCondition" RESTRICT;
DROP TYPE public."HrAssetStatus" RESTRICT;
DROP TYPE public."HrAssignmentStatus" RESTRICT;
DROP TYPE public."HrAttendanceOutcome" RESTRICT;
DROP TYPE public."HrAttendancePeriodStatus" RESTRICT;
DROP TYPE public."HrCalibrationStatus" RESTRICT;
DROP TYPE public."HrClockSessionStatus" RESTRICT;
DROP TYPE public."HrCompAwardType" RESTRICT;
DROP TYPE public."HrCompBudgetEntryType" RESTRICT;
DROP TYPE public."HrCompCycleStatus" RESTRICT;
DROP TYPE public."HrCompDecisionStatus" RESTRICT;
DROP TYPE public."HrCompEventType" RESTRICT;
DROP TYPE public."HrCompExceptionStatus" RESTRICT;
DROP TYPE public."HrCompHandoffStatus" RESTRICT;
DROP TYPE public."HrCompPayBasis" RESTRICT;
DROP TYPE public."HrCompPublishStatus" RESTRICT;
DROP TYPE public."HrCompRecommendationStatus" RESTRICT;
DROP TYPE public."HrCompRecordStatus" RESTRICT;
DROP TYPE public."HrDevelopmentPlanStatus" RESTRICT;
DROP TYPE public."HrEmploymentContractStatus" RESTRICT;
DROP TYPE public."HrLeaveAccrualFrequency" RESTRICT;
DROP TYPE public."HrLeaveEntitlementModel" RESTRICT;
DROP TYPE public."HrLeaveEntryKind" RESTRICT;
DROP TYPE public."HrLeaveJobStatus" RESTRICT;
DROP TYPE public."HrLeaveLedgerType" RESTRICT;
DROP TYPE public."HrLeaveRequestLifecycleStatus" RESTRICT;
DROP TYPE public."HrLeaveRequestStatus" RESTRICT;
DROP TYPE public."HrLeaveUnit" RESTRICT;
DROP TYPE public."HrLifecycleStatus" RESTRICT;
DROP TYPE public."HrLifecycleTaskOwnerType" RESTRICT;
DROP TYPE public."HrLifecycleTaskStatus" RESTRICT;
DROP TYPE public."HrLifecycleType" RESTRICT;
DROP TYPE public."HrLocationType" RESTRICT;
DROP TYPE public."HrOrganizationChangeStatus" RESTRICT;
DROP TYPE public."HrPayFrequency" RESTRICT;
DROP TYPE public."HrPayrollAuthoritativeRunStatus" RESTRICT;
DROP TYPE public."HrPayrollCalculationType" RESTRICT;
DROP TYPE public."HrPayrollComponentType" RESTRICT;
DROP TYPE public."HrPayrollJurisdictionStatus" RESTRICT;
DROP TYPE public."HrPayrollLineCategory" RESTRICT;
DROP TYPE public."HrPayrollPaymentStatus" RESTRICT;
DROP TYPE public."HrPayrollRegulatoryChangeStatus" RESTRICT;
DROP TYPE public."HrPayrollRunKind" RESTRICT;
DROP TYPE public."HrPayrollRunStatus" RESTRICT;
DROP TYPE public."HrPerformanceGoalStatus" RESTRICT;
DROP TYPE public."HrPerformancePublishStatus" RESTRICT;
DROP TYPE public."HrPerformanceReviewStatus" RESTRICT;
DROP TYPE public."HrPerformanceVisibility" RESTRICT;
DROP TYPE public."HrPositionLifecycleStatus" RESTRICT;
DROP TYPE public."HrProbationCaseStatus" RESTRICT;
DROP TYPE public."HrProbationRecommendation" RESTRICT;
DROP TYPE public."HrProbationReviewType" RESTRICT;
DROP TYPE public."HrProfileChangeRequestStatus" RESTRICT;
DROP TYPE public."HrPromotionCaseStatus" RESTRICT;
DROP TYPE public."HrPromotionReadinessState" RESTRICT;
DROP TYPE public."HrRecordStatus" RESTRICT;
DROP TYPE public."HrSeparationStatus" RESTRICT;
DROP TYPE public."HrSeparationType" RESTRICT;
DROP TYPE public."HrSupervisorAssignmentType" RESTRICT;
DROP TYPE public."HrSystemAccessStatus" RESTRICT;
DROP TYPE public."HrTimeCorrectionStatus" RESTRICT;
DROP TYPE public."HrTimeEventSource" RESTRICT;
DROP TYPE public."HrTimeEventType" RESTRICT;
DROP TYPE public."HrTimeTrackingMode" RESTRICT;
DROP TYPE public."HrTimeWorkerStatus" RESTRICT;
DROP TYPE public."HrTimesheetStatus" RESTRICT;
DROP TYPE public."HrWorkRelationshipStatus" RESTRICT;
DROP TYPE public."HrWorkflowApprovalMode" RESTRICT;
DROP TYPE public."HrWorkflowAssigneeType" RESTRICT;
DROP TYPE public."HrWorkflowDecision" RESTRICT;
DROP TYPE public."HrWorkflowInstanceStatus" RESTRICT;
DROP TYPE public."HrWorkflowStageRunStatus" RESTRICT;
DROP TYPE public."HrWorkforceEventStatus" RESTRICT;
DROP TYPE public."HrWorkforceEventType" RESTRICT;

ALTER TABLE public."HrVacancy" ADD CONSTRAINT "HrVacancy_routing_shape_check" CHECK (
    ("hiringTeamId" IS NOT NULL AND "responsibleHrTeamId" IS NOT NULL)
    OR ("hiringTeamId" IS NULL AND "responsibleHrTeamId" IS NULL AND "responsibleHrUserId" IS NOT NULL)
);

ALTER TABLE public."HrRecruitmentOfferVersion" ADD CONSTRAINT "HrRecruitmentOfferVersion_start_snapshot_check" CHECK (
    "employerName" IS NOT NULL AND length(btrim("employerName")) > 1
    AND "workplaceCountry" IS NOT NULL AND "workplaceCountry" ~ '^[A-Z]{2}$'
    AND "location" IS NOT NULL AND length(btrim("location")) > 1
    AND "startKind" IS NOT NULL AND "startLocalDate" IS NOT NULL AND "startTimezone" IS NOT NULL
    AND (
      ("startKind" = 'DATE_ONLY' AND "startLocalTime" IS NULL AND "startDate" IS NULL)
      OR ("startKind" = 'DATE_TIME' AND "startLocalTime" IS NOT NULL AND "startDate" IS NOT NULL)
    )
);

ALTER TABLE public."HrFinalHiringDecision" ADD CONSTRAINT "HrFinalHiringDecision_type_check"
    CHECK ("kind" = 'PRIMARY' AND "checklistSubmissionId" IS NOT NULL);
ALTER TABLE public."HrRecruitmentEvidenceDecision" ADD CONSTRAINT "HrRecruitmentEvidenceDecision_reference_check"
    CHECK ("inspectionId" IS NOT NULL);

-- Reject any remaining retired role grants before replacing the catalog type.
LOCK TABLE public."HrRole" IN ACCESS EXCLUSIVE MODE;
DO $roles$
BEGIN
    IF EXISTS (SELECT 1 FROM public."HrRole" WHERE key::text NOT IN ('ADMIN', 'HR_ADMIN', 'EMPLOYEE', 'AUDITOR')) THEN
        RAISE EXCEPTION 'Retired role definitions require the verified operational reset';
    END IF;
END $roles$;
ALTER TYPE public."HrRoleKey" RENAME TO "HrRoleKey_retired";
CREATE TYPE public."HrRoleKey" AS ENUM ('ADMIN', 'HR_ADMIN', 'EMPLOYEE', 'AUDITOR');
ALTER TABLE public."HrRole" ALTER COLUMN key TYPE public."HrRoleKey" USING key::text::public."HrRoleKey";
DROP TYPE public."HrRoleKey_retired" RESTRICT;

COMMIT;
