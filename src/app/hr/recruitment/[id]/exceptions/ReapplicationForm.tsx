"use client";

import type { ReactNode } from "react";
import { z } from "zod";
import { RecruitmentForm } from "@/components/RecruitmentForm";
import { reviewRecruitmentException } from "./actions";

export function ReapplicationForm({ children, policyEnd }: { children: ReactNode; policyEnd?: string }) {
  return <RecruitmentForm action={reviewRecruitmentException} className="space-y-3" validate={form => {
    const expiry = z.iso.datetime().safeParse(new FormData(form).get("expiresAt"));
    if (!expiry.success) return { expiresAt: "Enter a UTC date and time in the format YYYY-MM-DDTHH:mm:ssZ." };
    const timestamp = Date.parse(expiry.data);
    if (timestamp <= Date.now()) return { expiresAt: "Choose a future expiry." };
    if (policyEnd && timestamp > Date.parse(policyEnd)) return { expiresAt: `Choose an expiry on or before ${policyEnd}.` };
    return {};
  }}>{children}</RecruitmentForm>;
}
