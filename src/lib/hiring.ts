import { z } from "zod";
import { countryPhoneOptions, normalizePhoneForCountry } from "./phone";
import {
  resolveRoleAppliedFor,
  roleAppliedForOptions,
} from "./recruitment-options";
import {
  employmentTypeOptions,
  stage1WorkModeOptions,
  yesNoOptions,
} from "./stage1-fields";
export const stageStatuses = [
  "Locked",
  "Available",
  "In Progress",
  "Submitted",
  "Under Review",
  "Approved",
  "Correction Requested",
  "Rejected",
  "Completed",
] as const;
export const applicationStatuses = [
  "Application Submitted",
  "Screening",
  "Candidate Information Required",
  "Interview Scheduled",
  "Assessment Required",
  "Offer Pending",
  "Offer Sent",
  "Offer Accepted",
  "Agreement Pending",
  "Onboarding Pending",
  "Final Review",
  "Enrollment Completed",
  "Hired",
  "Rejected",
] as const;
export type StageStatus = (typeof stageStatuses)[number];
export function isStageStatus(value: unknown): value is StageStatus {
  return (
    typeof value === "string" &&
    (stageStatuses as readonly string[]).includes(value)
  );
}
export function toStageStatus(
  value: unknown,
  fallback: StageStatus = "Locked",
): StageStatus {
  return isStageStatus(value) ? value : fallback;
}
export const stages = [
  {
    order: 1,
    key: "initial-application",
    title: "Initial Application",
    applicantAction:
      "Submit your first-stage application and signed privacy consent.",
  },
  {
    order: 2,
    key: "candidate-information",
    title: "Candidate Information / Identity Verification",
    applicantAction: "Provide HR and identity details after Stage 1 approval.",
  },
  {
    order: 3,
    key: "screening-assessment",
    title: "Screening / Interview / Assessment",
    applicantAction:
      "Review admin instructions, confirm availability, and upload assessment if requested.",
  },
  {
    order: 4,
    key: "offer",
    title: "Offer Stage",
    applicantAction: "Review, accept, or decline the offer when released.",
  },
  {
    order: 5,
    key: "employment-agreement",
    title: "Employment Agreement + Role Schedule",
    applicantAction: "Review terms, role schedule, and e-sign agreement.",
  },
  {
    order: 6,
    key: "onboarding",
    title: "Onboarding Form",
    applicantAction:
      "Submit payroll, next-of-kin, access, and start-date details.",
  },
  {
    order: 7,
    key: "policy-acknowledgements",
    title: "Policy, Privacy, and Access Acknowledgements",
    applicantAction:
      "Acknowledge privacy, policy, confidentiality, communications, and system-access rules.",
  },
  {
    order: 8,
    key: "final-hr-approval",
    title: "Final HR Approval",
    applicantAction: "HR confirms completion and employee-file readiness.",
  },
] as const;
export const workModes = stage1WorkModeOptions;
export const idTypes = [
  "National Identification Number / NIN",
  "International Passport",
  "Driver’s Licence",
  "Voter’s Card",
  "Other Government-issued ID",
] as const;
export const optionalText = (max = 1000) =>
  z.string().trim().max(max).optional().or(z.literal(""));
export const optionalUrl = z
  .string()
  .trim()
  .url("Enter a valid URL, or leave this blank.")
  .optional()
  .or(z.literal(""));
export const initialApplicationSchema = z
  .object({
    firstName: z.string().trim().min(1, "Enter your first name."),
    middleInitial: optionalText(50),
    lastName: z.string().trim().min(1, "Enter your last name."),
    preferredName: optionalText(100),
    residentialAddress: z
      .string()
      .trim()
      .min(2, "Enter your residential address."),
    email: z.string().email("Enter a valid email address."),
    phoneCountryIso: z.enum(
      countryPhoneOptions.map((country) => country.iso) as [
        string,
        ...string[],
      ],
      { error: () => ({ message: "Select a valid country." }) },
    ),
    phoneNational: z.string().min(4, "Enter a phone number."),
    stateOfResidence: optionalText(120),
    lgaOfResidence: optionalText(120),
    nationality: optionalText(120),
    rightToWorkNigeria: z
      .enum(["Yes", "No", "N/A"])
      .optional()
      .or(z.literal("")),
    genderForHr: optionalText(40),
    role: z.enum(roleAppliedForOptions, {
      error: () => ({ message: "Select the role you are applying for." }),
    }),
    otherRole: optionalText(100),
    experienceLevel: optionalText(80),
    employmentType: z.enum(employmentTypeOptions, {
      error: () => ({ message: "Select an employment type." }),
    }),
    workMode: z.enum(stage1WorkModeOptions, {
      error: () => ({ message: "Select a work mode preference." }),
    }),
    availableStartDate: optionalText(40),
    noticePeriod: optionalText(100),
    salaryExpectation: optionalText(100),
    salaryNegotiable: z.enum(yesNoOptions).optional().or(z.literal("")),
    canWorkMondayFriday: z.enum(yesNoOptions).optional().or(z.literal("")),
    preferredWorkingTime: optionalText(100),
    heardAboutUs: optionalText(160),
    skills: z.string().min(2, "Enter at least one relevant skill."),
    portfolioUrl: optionalUrl,
    portfolioAvailable: optionalText(20),
    certificatesAvailable: optionalText(20),
    certificatesNote: optionalText(300),
    otherDocumentNote: optionalText(300),
    educationHistory: optionalText(2000),
    employmentHistory: optionalText(2000),
    message: z
      .string()
      .trim()
      .min(10, "Enter a short application message.")
      .max(1500),
    referee1Name: optionalText(120),
    referee1CompanyRole: optionalText(160),
    referee1Relationship: optionalText(80),
    referee1Phone: optionalText(80),
    referee1Email: z
      .string()
      .trim()
      .email("Enter a valid referee email, or leave this blank.")
      .optional()
      .or(z.literal("")),
    referee1MayContact: z.enum(yesNoOptions).optional().or(z.literal("")),
    referee2Name: optionalText(120),
    referee2CompanyRole: optionalText(160),
    referee2Relationship: optionalText(80),
    referee2Phone: optionalText(80),
    referee2Email: z
      .string()
      .trim()
      .email("Enter a valid referee email, or leave this blank.")
      .optional()
      .or(z.literal("")),
    referee2MayContact: z.enum(yesNoOptions).optional().or(z.literal("")),
    declarationAccuracy: z.literal("on", {
      error: () => ({ message: "Confirm the declaration." }),
    }),
    privacyConsent: z.literal("on", {
      error: () => ({
        message: "Consent is required to process your application.",
      }),
    }),
    signatureName: z
      .string()
      .min(2, "Type your legal name as your electronic signature."),
    signatureConsent: z.literal("on", {
      error: () => ({ message: "Confirm your electronic signature." }),
    }),
  })
  .superRefine((data, ctx) => {
    const phone = normalizePhoneForCountry(
      data.phoneCountryIso,
      data.phoneNational,
    );
    if (!phone.valid)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["phoneNational"],
        message: phone.error,
      });
    if (data.role === "Other" && !data.otherRole?.trim())
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["otherRole"],
        message: "Specify the role when Other is selected.",
      });
  });
export function toStage1SubmissionPayload(
  data: z.infer<typeof initialApplicationSchema>,
) {
  const phone = normalizePhoneForCountry(
    data.phoneCountryIso,
    data.phoneNational,
  );
  if (!phone.valid) throw new Error(phone.error);
  const location =
    [data.lgaOfResidence, data.stateOfResidence].filter(Boolean).join(", ") ||
    data.residentialAddress;
  return {
    ...data,
    roleAppliedFor: resolveRoleAppliedFor(data.role, data.otherRole),
    experienceLevel: data.experienceLevel || "Not specified",
    phoneCountryIso: phone.iso,
    phoneCountryName: phone.countryName,
    phoneDialCode: phone.dialCode,
    phoneNational: phone.nationalNumber,
    phoneE164: phone.e164,
    fullName: [data.firstName, data.middleInitial, data.lastName]
      .filter(Boolean)
      .join(" "),
    location,
  };
}
export function generateApplicationId(sequence: number, date = new Date()) {
  return `ZA-APP-${date.getUTCFullYear()}-${String(sequence).padStart(5, "0")}`;
}
export function maskSensitive(value: string) {
  const clean = value.replace(/\s+/g, "");
  return clean.length <= 4
    ? "****"
    : `${"*".repeat(Math.max(4, clean.length - 4))}${clean.slice(-4)}`;
}
export const stage1DownloadAllowedStatuses: StageStatus[] = [
  "Approved",
  "Completed",
];
export type Stage1DownloadEligibilityInput = {
  stagePresent: boolean;
  submissionPresent: boolean;
  submissionSubmitted: boolean;
  signaturePresent: boolean;
  signatureConfirmed: boolean;
  signedAtPresent: boolean;
  stageStatus: StageStatus;
};
export function isStage1DownloadEligible(
  input: Stage1DownloadEligibilityInput,
) {
  return (
    input.stagePresent &&
    input.submissionPresent &&
    input.submissionSubmitted &&
    input.signaturePresent &&
    input.signatureConfirmed &&
    input.signedAtPresent &&
    stage1DownloadAllowedStatuses.includes(input.stageStatus)
  );
}
export function canDownloadDocument(
  status: StageStatus,
  signed: boolean,
  submittedAt?: string | null,
  signedAt?: string | null,
) {
  return isStage1DownloadEligible({
    stagePresent: true,
    submissionPresent: true,
    submissionSubmitted: Boolean(submittedAt),
    signaturePresent: signed,
    signatureConfirmed: signed,
    signedAtPresent: Boolean(signedAt),
    stageStatus: status,
  });
}
export function sanitizeDownloadFilenamePart(value: string) {
  return (
    value
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^[-.]+|[-.]+$/g, "")
      .slice(0, 80) || "application"
  );
}
export const documentStatuses = [
  "Locked",
  "Not Started",
  "In Progress",
  "Submitted",
  "Signed",
  "Under Review",
  "Correction Requested",
  "Approved",
  "Download Available",
] as const;
export function isAccessCodeUsable(
  input: { expiresAt: Date; usedAt?: Date | null },
  now = new Date(),
) {
  return !input.usedAt && input.expiresAt.getTime() > now.getTime();
}
export function getStage1ApprovalEffects() {
  return {
    stage1Status: "Approved",
    stage2Status: "Available",
    applicationStatus: "Candidate Information Required",
    currentStageOrder: 2,
  } as const;
}
export function adminActionAuditName(
  action: "approve" | "reject" | "correction",
) {
  if (action === "approve") return "Admin approved Stage 1";
  if (action === "reject") return "Admin rejected Stage 1";
  return "Admin requested correction";
}

export const stage2GenderOptions = [
  "Male",
  "Female",
  "Prefer not to say",
] as const;
export const stage2IdTypeOptions = idTypes;
export const stage2AcceptedMimeTypes = new Set([
  "application/pdf",
  "image/jpeg",
  "image/pjpeg",
  "image/jpg",
  "image/png",
  "image/x-png",
  "image/webp",
]);
export const stage2AcceptedExtensions = new Set([
  "pdf",
  "jpg",
  "jpeg",
  "png",
  "webp",
]);
export const stage2PhoneCountrySchema = z.enum(
  countryPhoneOptions.map((country) => country.iso) as [string, ...string[]],
  { error: () => ({ message: "Select a valid country." }) },
);
// Candidate form schemas validate business fields. The stage actions authenticate the HTTP-only cookie.
export const stage2SubmissionSchema = z
  .object({
    fullLegalName: z.string().trim().min(2, "Enter your full legal name."),
    dateOfBirth: z.string().trim().min(1, "Enter your date of birth."),
    gender: z.enum(stage2GenderOptions, {
      error: () => ({ message: "Select a gender option." }),
    }),
    nationality: z.string().trim().min(2, "Enter your nationality."),
    stateOfOrigin: z.string().trim().min(2, "Enter your state of origin."),
    stateOfResidence: z
      .string()
      .trim()
      .min(2, "Enter your state of residence."),
    lga: z.string().trim().min(2, "Enter your LGA."),
    residentialAddress: z
      .string()
      .trim()
      .min(5, "Enter your residential address."),
    currentCity: z.string().trim().min(2, "Enter your current city/location."),
    applicantPhoneCountryIso: stage2PhoneCountrySchema,
    applicantPhoneNational: z
      .string()
      .trim()
      .min(4, "Enter your phone number."),
    email: z.string().trim().email("Enter a valid email address."),
    primaryIdType: z.enum(stage2IdTypeOptions, {
      error: () => ({ message: "Select a primary ID type." }),
    }),
    primaryIdNumber: z.string().trim().min(2, "Enter your primary ID number."),
    primaryIdIssuingAuthority: z
      .string()
      .trim()
      .min(2, "Enter the primary ID issuing authority."),
    primaryIdIssueDate: optionalText(40),
    primaryIdExpiryDate: optionalText(40),
    secondaryIdType: optionalText(120),
    secondaryIdNumber: optionalText(80),
    secondaryIdIssuingAuthority: optionalText(160),
    secondaryIdIssueDate: optionalText(40),
    secondaryIdExpiryDate: optionalText(40),
    emergencyContactName: z
      .string()
      .trim()
      .min(2, "Enter emergency contact name."),
    emergencyContactRelationship: z
      .string()
      .trim()
      .min(2, "Enter relationship."),
    emergencyContactPhoneCountryIso: stage2PhoneCountrySchema,
    emergencyContactPhoneNational: z
      .string()
      .trim()
      .min(4, "Enter emergency contact phone."),
    emergencyContactAddress: optionalText(500),
    declarationAccuracy: z.literal("on", {
      error: () => ({ message: "Confirm the declaration." }),
    }),
    identityProcessingConsent: z.literal("on", {
      error: () => ({ message: "Consent is required." }),
    }),
    signatureName: z
      .string()
      .trim()
      .min(2, "Type your name as your electronic signature."),
    signatureConsent: z.literal("on", {
      error: () => ({ message: "Confirm your electronic signature." }),
    }),
  })
  .superRefine((data, ctx) => {
    const applicantPhone = normalizePhoneForCountry(
      data.applicantPhoneCountryIso,
      data.applicantPhoneNational,
    );
    if (!applicantPhone.valid)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["applicantPhoneNational"],
        message: applicantPhone.error,
      });
    const emergencyPhone = normalizePhoneForCountry(
      data.emergencyContactPhoneCountryIso,
      data.emergencyContactPhoneNational,
    );
    if (!emergencyPhone.valid)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["emergencyContactPhoneNational"],
        message: emergencyPhone.error,
      });
  });
export type Stage2SubmissionInput = z.infer<typeof stage2SubmissionSchema>;
export function toStage2SubmissionPayload(data: Stage2SubmissionInput) {
  const applicantPhone = normalizePhoneForCountry(
    data.applicantPhoneCountryIso,
    data.applicantPhoneNational,
  );
  const emergencyPhone = normalizePhoneForCountry(
    data.emergencyContactPhoneCountryIso,
    data.emergencyContactPhoneNational,
  );
  if (!applicantPhone.valid) throw new Error(applicantPhone.error);
  if (!emergencyPhone.valid) throw new Error(emergencyPhone.error);
  const {
    declarationAccuracy,
    identityProcessingConsent,
    signatureConsent,
    signatureName,
    primaryIdNumber,
    secondaryIdNumber,
    applicantPhoneNational: _appPhoneRaw,
    emergencyContactPhoneNational: _emergencyPhoneRaw,
    ...safeData
  } = data;
  const secondaryProvided = Boolean(
    data.secondaryIdType ||
    data.secondaryIdNumber ||
    data.secondaryIdIssuingAuthority ||
    data.secondaryIdIssueDate ||
    data.secondaryIdExpiryDate,
  );
  return {
    ...safeData,
    primaryIdNumber,
    primaryIdNumberMasked: maskSensitive(primaryIdNumber),
    secondaryIdNumber,
    secondaryIdNumberMasked: secondaryIdNumber
      ? maskSensitive(secondaryIdNumber)
      : "",
    hasSecondaryId: secondaryProvided,
    applicantPhoneCountryIso: applicantPhone.iso,
    applicantPhoneCountryName: applicantPhone.countryName,
    applicantPhoneDialCode: applicantPhone.dialCode,
    applicantPhoneNational: applicantPhone.nationalNumber,
    applicantPhoneE164: applicantPhone.e164,
    emergencyContactPhoneCountryIso: emergencyPhone.iso,
    emergencyContactPhoneCountryName: emergencyPhone.countryName,
    emergencyContactPhoneDialCode: emergencyPhone.dialCode,
    emergencyContactPhoneNational: emergencyPhone.nationalNumber,
    emergencyContactPhoneE164: emergencyPhone.e164,
    declarationAccuracy: declarationAccuracy === "on",
    identityProcessingConsent: identityProcessingConsent === "on",
    signatureConsent: signatureConsent === "on",
    signatureName,
  };
}
export function getStage2ApprovalEffects() {
  return {
    stage2Status: "Approved",
    stage3Status: "Available",
    applicationStatus: "Screening",
    currentStageOrder: 3,
  } as const;
}

export const stage3ScreeningTypes = [
  "Screening",
  "Interview",
  "Assessment",
  "Interview + Assessment",
] as const;
export const stage3InterviewModes = [
  "Online",
  "Phone",
  "In person",
  "Not applicable",
] as const;
export const stage3InstructionLimits = {
  title: 160, instructions: 5000, location: 500, meetingLink: 2048, allowedUploadNote: 500,
};

export function stage3IncludesInterview(type: string) {
  return type === "Interview" || type === "Interview + Assessment";
}

const optionalStage3Date = (message: string) =>
  z.string().trim().pipe(z.union([z.literal(""), z.iso.datetime({ local: true, error: message })])).optional();

const optionalStage3MeetingLink = z.string().trim()
  .max(stage3InstructionLimits.meetingLink, "Use at most 2048 characters for the meeting link.")
  .pipe(z.union([z.literal(""), z.url({ protocol: /^https?$/, error: "Enter a meeting link starting with https:// or http://, or leave it blank." })]))
  .optional();

export const stage3InstructionSchema = z.object({
  screeningType: z.enum(stage3ScreeningTypes, { error: "Select a screening type." }),
  title: z.string().trim().min(2, "Enter a Stage 3 title of at least 2 characters.")
    .max(stage3InstructionLimits.title, "Use at most 160 characters for the title."),
  instructions: z.string().trim().min(5, "Enter at least 5 characters of candidate instructions.")
    .max(stage3InstructionLimits.instructions, "Use at most 5000 characters for candidate instructions."),
  interviewMode: z.enum(stage3InterviewModes, { error: "Select an interview mode." }),
  meetingLink: optionalStage3MeetingLink,
  location: z.string().trim().max(stage3InstructionLimits.location, "Use at most 500 characters for the location.").optional(),
  scheduledAt: optionalStage3Date("Enter a valid scheduled date and time."),
  deadlineAt: optionalStage3Date("Enter a valid deadline date and time."),
  requiresCandidateResponse: z.boolean().default(false),
  requiresUpload: z.boolean().default(false),
  allowedUploadNote: z.string().trim().max(stage3InstructionLimits.allowedUploadNote, "Use at most 500 characters for upload instructions.").optional(),
}).refine(data => !stage3IncludesInterview(data.screeningType) || data.interviewMode !== "Not applicable", {
  path: ["interviewMode"], message: "Select how the interview will take place.",
}).transform(data => ({
  ...data,
  interviewMode: stage3IncludesInterview(data.screeningType) ? data.interviewMode : "Not applicable" as const,
  meetingLink: stage3IncludesInterview(data.screeningType) ? data.meetingLink || "" : "",
  location: stage3IncludesInterview(data.screeningType) ? data.location || "" : "",
  scheduledAt: stage3IncludesInterview(data.screeningType) ? data.scheduledAt || "" : "",
  deadlineAt: data.deadlineAt || "",
  allowedUploadNote: data.requiresUpload ? data.allowedUploadNote || "" : "",
}));
export type Stage3InstructionInput = z.infer<typeof stage3InstructionSchema>;
export type Stage3Metadata = Stage3InstructionInput & {
  releasedAt?: string;
  releasedByAdminEmail?: string;
  updatedAt?: string;
};
export function parseStage3Metadata(value: unknown): Partial<Stage3Metadata> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Partial<Stage3Metadata>)
    : {};
}
export const stage3SubmissionSchema = z.object({
  availability: optionalText(500),
  responseMessage: optionalText(3000),
  declarationAccuracy: z.literal("on", {
    error: () => ({ message: "Confirm the declaration." }),
  }),
});
export type Stage3SubmissionInput = z.infer<typeof stage3SubmissionSchema>;
export function isStage3InstructionResponse(payload: unknown) {
  return Boolean(payload && typeof payload === "object" && "declarationAccuracy" in payload && payload.declarationAccuracy === true);
}

export function toStage3SubmissionPayload(data: Stage3SubmissionInput) {
  const { declarationAccuracy, ...safeData } = data;
  return { ...safeData, declarationAccuracy: declarationAccuracy === "on" };
}

export const offerStatuses = [
  "Draft",
  "Released",
  "Accepted",
  "Declined",
  "Withdrawn",
  "Expired",
] as const;
export const offerWorkModes = [
  "Remote",
  "Hybrid",
  "On-site",
  "Flexible",
] as const;
export const offerSchema = z.object({
  roleOffered: z.string().trim().min(2, "Enter the offered role.").max(160),
  salary: z.string().trim().min(2, "Enter compensation details.").max(500),
  startDate: z.string().trim().min(1, "Enter start date."),
  workMode: z.string().trim().min(2, "Enter work mode.").max(80),
  reportingManager: optionalText(160),
  probationPeriod: optionalText(160),
  offerExpiryDate: optionalText(40),
  specialConditions: optionalText(3000),
});
export const offerDecisionSchema = z.object({
  decision: z.enum(["accept", "decline"]),
  candidateDecisionNote: optionalText(1000),
  confirmation: z.literal("on", {
    error: () => ({ message: "Confirm your decision." }),
  }),
});
export type OfferInput = z.infer<typeof offerSchema>;
export function parseOfferDate(value: string) {
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) throw new Error("Invalid offer date");
  return date;
}
export function isOfferExpired(
  input?: { status: string; offerExpiryDate?: Date | null } | null,
  now = new Date(),
) {
  return Boolean(
    input?.offerExpiryDate &&
    input.status === "Released" &&
    input.offerExpiryDate.getTime() < now.getTime(),
  );
}

const parseableDateString = (field: string) =>
  z.string().trim().min(1, `${field} is required.`).refine((value) => !Number.isNaN(new Date(`${value}T00:00:00.000Z`).getTime()), `${field} must be a valid date.`);

export const stage5AgreementSchema = z.object({
  title: z.string().trim().min(2, "Enter the agreement title.").max(160),
  version: z.coerce.number().int().positive("Version must be a positive whole number."),
  agreementText: z.string().trim().min(20, "Enter the employment agreement text.").max(50000),
  roleOffered: z.string().trim().min(2, "Enter the offered role.").max(160),
  departmentTeam: optionalText(160),
  reportingManager: optionalText(160),
  startDate: parseableDateString("Start date"),
  workMode: z.string().trim().min(2, "Enter the work mode.").max(80),
  compensationSalary: z.string().trim().min(2, "Enter compensation details.").max(500),
  probationPeriod: optionalText(160),
  workingHours: z.string().trim().min(2, "Enter working hours.").max(1000),
  dutiesAndResponsibilities: z.string().trim().min(5, "Enter duties and responsibilities.").max(5000),
  confidentialityAndDataProtection: z.string().trim().min(5, "Enter the confidentiality/data protection clause.").max(5000),
  equipmentAndSystemAccess: z.string().trim().min(5, "Enter the equipment/system access note.").max(3000),
  specialConditions: optionalText(3000),
  agreementExpiryDate: z.string().trim().optional().or(z.literal("")).refine((value) => !value || !Number.isNaN(new Date(`${value}T00:00:00.000Z`).getTime()), "Agreement expiry date must be valid."),
});
export type Stage5AgreementInput = z.infer<typeof stage5AgreementSchema>;
export type Stage5RoleSchedule = Omit<Stage5AgreementInput, "title" | "version" | "agreementText">;
export function toStage5RoleSchedule(data: Stage5AgreementInput): Stage5RoleSchedule {
  const { title: _title, version: _version, agreementText: _agreementText, ...roleSchedule } = data;
  return roleSchedule;
}
export function parseStage5RoleSchedule(value: unknown): Partial<Stage5RoleSchedule> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Partial<Stage5RoleSchedule>) : {};
}
export function parseStage5Date(value: string) { return parseOfferDate(value); }

export const stage5CandidateSubmissionSchema = z.object({
  agreementRead: z.literal("on", { error: () => ({ message: "Confirm you have read the agreement." }) }),
  understanding: z.literal("on", { error: () => ({ message: "Confirm your understanding." }) }),
  onboardingStillRequired: z.literal("on", { error: () => ({ message: "Confirm onboarding remains required." }) }),
  accuracy: z.literal("on", { error: () => ({ message: "Confirm accuracy." }) }),
  electronicSignatureConsent: z.literal("on", { error: () => ({ message: "Consent to electronic signature is required." }) }),
  signatureName: z.string().trim().min(2, "Type your full legal name as your electronic signature.").max(160),
});
export type Stage5CandidateSubmissionInput = z.infer<typeof stage5CandidateSubmissionSchema>;
export function toStage5SubmissionPayload(data: Stage5CandidateSubmissionInput, agreementId: string, agreementVersion: number) {
  return { agreementId, agreementVersion, confirmations: { agreementRead: true, understanding: true, onboardingStillRequired: true, accuracy: true, electronicSignatureConsent: true } };
}

const limited = (label: string, max = 300) => z.string().trim().min(1, `${label} is required.`).max(max, `${label} is too long.`);
const optionalLimited = (max = 1000) => z.string().trim().max(max).optional().or(z.literal(""));
export const onboardingDocumentKinds = ["bankProof", "statutoryDocument", "additionalDocument"] as const;
export const stage6CandidateSchema = z.object({
  fullLegalName: limited("Full legal name", 160), preferredName: optionalLimited(120), dateOfBirth: limited("Date of birth", 40), residentialAddress: limited("Residential address", 500), currentCity: limited("Current city", 120), stateOfResidence: limited("State of residence", 120), nationality: limited("Nationality", 120), phoneNumber: limited("Phone number", 80), email: z.string().trim().email("Enter a valid email address.").max(180),
  confirmedStartDate: limited("Confirmed start date", 40), preferredStartDateNotes: optionalLimited(500), workModeReadiness: limited("Work mode readiness", 500), equipmentNeeds: limited("Equipment needs", 500), internetPowerReadiness: limited("Internet/power readiness", 500), availabilityForOrientation: limited("Orientation availability", 500), emergencyStartConstraints: optionalLimited(500),
  nextOfKinName: limited("Next of kin name", 160), nextOfKinRelationship: limited("Next of kin relationship", 120), nextOfKinPhone: limited("Next of kin phone", 80), nextOfKinEmail: z.string().trim().email("Enter a valid next-of-kin email, or leave it blank.").max(180).optional().or(z.literal("")), nextOfKinAddress: optionalLimited(500), emergencyContactName: limited("Emergency contact name", 160), emergencyContactRelationship: limited("Emergency contact relationship", 120), emergencyContactPhone: limited("Emergency contact phone", 80), emergencyContactAddress: optionalLimited(500),
  bankName: limited("Bank name", 160), accountName: limited("Account name", 160), accountNumber: z.string().trim().regex(/^\d{6,20}$/, "Enter a valid account number using 6 to 20 digits."), taxIdentificationNumber: optionalLimited(80), pensionProvider: optionalLimited(160), pensionAccountNumber: optionalLimited(80), nationalIdentificationNumber: optionalLimited(80), statutoryContributionNotes: optionalLimited(1000),
  declarationAccuracy: z.literal("on", { error: () => ({ message: "Confirm the accuracy declaration." }) }), payrollProcessingConsent: z.literal("on", { error: () => ({ message: "Confirm payroll/statutory processing consent." }) }), employmentAdministrationConsent: z.literal("on", { error: () => ({ message: "Confirm employment administration processing consent." }) }), finalApprovalAcknowledgement: z.literal("on", { error: () => ({ message: "Confirm final approval acknowledgement." }) }), changeNotificationAgreement: z.literal("on", { error: () => ({ message: "Confirm change notification agreement." }) }), electronicSignatureConsent: z.literal("on", { error: () => ({ message: "Confirm electronic signature consent." }) }), signatureName: z.string().trim().min(2, "Type your full legal name as your electronic signature.").max(160),
});
export type Stage6CandidateInput = z.infer<typeof stage6CandidateSchema>;
export const stage6AdminDecisionSchema = z.object({ applicationDbId: z.string().min(1), action: z.enum(["approve", "correction", "reject"]), notes: z.string().trim().max(1000).optional().or(z.literal("")) });

export const stage7CandidateSchema = z.object({
  privacyAcknowledgement: z.literal("on", { error: () => ({ message: "Confirm the data privacy acknowledgement." }) }),
  policyAcknowledgement: z.literal("on", { error: () => ({ message: "Confirm the company policy acknowledgement." }) }),
  confidentialityAcknowledgement: z.literal("on", { error: () => ({ message: "Confirm the confidentiality acknowledgement." }) }),
  systemAccessAcknowledgement: z.literal("on", { error: () => ({ message: "Confirm the system access and property acknowledgement." }) }),
  communicationAcknowledgement: z.literal("on", { error: () => ({ message: "Confirm the communication and conduct acknowledgement." }) }),
  finalDeclaration: z.literal("on", { error: () => ({ message: "Confirm the final declaration." }) }),
  finalHrApprovalUnderstanding: z.literal("on", { error: () => ({ message: "Confirm Stage 8 final HR approval is still required." }) }),
  electronicSignatureConsent: z.literal("on", { error: () => ({ message: "Confirm electronic signature consent." }) }),
  signatureName: z.string().trim().min(2, "Type your full legal name as your electronic signature.").max(160),
  candidateNote: optionalLimited(1000),
});
export type Stage7CandidateInput = z.infer<typeof stage7CandidateSchema>;
export const stage7AdminDecisionSchema = z.object({ applicationDbId: z.string().min(1), action: z.enum(["approve", "correction", "reject"]), notes: z.string().trim().max(1000).optional().or(z.literal("")) });
export function toStage7SubmissionPayload(data: Stage7CandidateInput) {
  const { signatureName: _signatureName, privacyAcknowledgement, policyAcknowledgement, confidentialityAcknowledgement, systemAccessAcknowledgement, communicationAcknowledgement, finalDeclaration, finalHrApprovalUnderstanding, electronicSignatureConsent, candidateNote } = data;
  return {
    acknowledgementVersion: 1,
    sections: {
      privacyAcknowledgement: privacyAcknowledgement === "on",
      policyAcknowledgement: policyAcknowledgement === "on",
      confidentialityAcknowledgement: confidentialityAcknowledgement === "on",
      systemAccessAcknowledgement: systemAccessAcknowledgement === "on",
      communicationAcknowledgement: communicationAcknowledgement === "on",
      finalDeclaration: finalDeclaration === "on",
      finalHrApprovalUnderstanding: finalHrApprovalUnderstanding === "on",
      electronicSignatureConsent: electronicSignatureConsent === "on",
    },
    candidateNotePresent: Boolean(candidateNote),
    candidateNote: candidateNote || "",
  };
}

export const stage8ChecklistKeys = [
  "stage1ApplicationReviewed",
  "candidateIdentityReviewed",
  "roleConsistencyReviewed",
  "stage3ScreeningApproved",
  "stage4OfferAccepted",
  "stage5AgreementApproved",
  "stage6OnboardingApproved",
  "onboardingDocumentsReviewed",
  "payrollStatutoryHandlingReviewed",
  "emergencyDetailsReviewed",
  "stage7AcknowledgementsApproved",
  "confidentialityAcknowledgementCompleted",
  "systemAccessAcknowledgementCompleted",
  "employeeFileReady",
  "startDateReady",
  "reportingManagerWorkModeReviewed",
  "roleScheduleNotesReviewed",
  "outstandingConditionsResolved",
  "finalHrReviewComplete",
  "workflowCanBeMarkedHired",
] as const;

const stage8ChecklistShape = Object.fromEntries(
  stage8ChecklistKeys.map((key) => [key, z.literal("on", { error: () => ({ message: "Confirm every required final HR checklist item before final approval." }) })]),
) as Record<(typeof stage8ChecklistKeys)[number], z.ZodLiteral<"on">>;

export const stage8AdminFinalDecisionSchema = z.object({
  applicationDbId: z.string().min(1),
  action: z.enum(["finalize", "correction", "reject"]),
  finalHrNotes: z.string().trim().max(1500).optional().or(z.literal("")),
  candidateFacingNote: z.string().trim().max(1000).optional().or(z.literal("")),
}).and(z.object(stage8ChecklistShape).partial()).superRefine((data, ctx) => {
  if (data.action !== "finalize") return;
  for (const key of stage8ChecklistKeys) {
    if (data[key] !== "on") ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: "Required for final HR approval." });
  }
});
export type Stage8AdminFinalDecisionInput = z.infer<typeof stage8AdminFinalDecisionSchema>;
export function toStage8ChecklistPayload(data: Stage8AdminFinalDecisionInput) {
  return { checklistVersion: 1, confirmed: Object.fromEntries(stage8ChecklistKeys.map((key) => [key, data[key] === "on"])), finalHrNotesPresent: Boolean(data.finalHrNotes), candidateFacingNote: data.candidateFacingNote || "" };
}

export function toStage6SubmissionPayload(data: Stage6CandidateInput) {
  const { signatureName: _signatureName, accountNumber, taxIdentificationNumber, pensionAccountNumber, nationalIdentificationNumber, declarationAccuracy, payrollProcessingConsent, employmentAdministrationConsent, finalApprovalAcknowledgement, changeNotificationAgreement, electronicSignatureConsent, ...rest } = data;
  return { ...rest, accountNumber, taxIdentificationNumber, pensionAccountNumber, nationalIdentificationNumber, accountNumberMasked: maskSensitive(accountNumber), taxIdentificationNumberMasked: taxIdentificationNumber ? maskSensitive(taxIdentificationNumber) : "", pensionAccountNumberMasked: pensionAccountNumber ? maskSensitive(pensionAccountNumber) : "", nationalIdentificationNumberMasked: nationalIdentificationNumber ? maskSensitive(nationalIdentificationNumber) : "", hasTaxIdentificationNumber: Boolean(taxIdentificationNumber), hasPensionAccountNumber: Boolean(pensionAccountNumber), hasNationalIdentificationNumber: Boolean(nationalIdentificationNumber), declarations: { declarationAccuracy: declarationAccuracy === "on", payrollProcessingConsent: payrollProcessingConsent === "on", employmentAdministrationConsent: employmentAdministrationConsent === "on", finalApprovalAcknowledgement: finalApprovalAcknowledgement === "on", changeNotificationAgreement: changeNotificationAgreement === "on", electronicSignatureConsent: electronicSignatureConsent === "on" } };
}
