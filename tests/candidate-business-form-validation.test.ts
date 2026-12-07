import { describe, expect, it } from "vitest";
import {
  offerDecisionSchema,
  stage3SubmissionSchema,
  stage5CandidateSubmissionSchema,
} from "../src/lib/hiring";

describe("candidate business forms use cookie authentication outside the schema", () => {
  const agreement = {
    agreementRead: "on",
    understanding: "on",
    onboardingStillRequired: "on",
    accuracy: "on",
    electronicSignatureConsent: "on",
    signatureName: "Synthetic Applicant",
  };

  it.each([
    ["screening", stage3SubmissionSchema, { declarationAccuracy: "on" }, "declarationAccuracy"],
    ["offer acceptance", offerDecisionSchema, { decision: "accept", confirmation: "on" }, "confirmation"],
    ["offer decline", offerDecisionSchema, { decision: "decline", confirmation: "on" }, "confirmation"],
    ["agreement signing", stage5CandidateSubmissionSchema, agreement, "electronicSignatureConsent"],
  ] as const)("validates %s fields without a form credential", (_name, schema, fields, requiredField) => {
    const formData = new FormData();
    for (const [key, value] of Object.entries(fields)) formData.set(key, value);
    expect(schema.safeParse(Object.fromEntries(formData)).success).toBe(true);

    formData.delete(requiredField);
    expect(schema.safeParse(Object.fromEntries(formData)).success).toBe(false);
  });
});
