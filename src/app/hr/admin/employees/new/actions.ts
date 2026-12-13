"use server";

import { createEmployeeAction } from "../actions";
import { redirect } from "next/navigation";

export async function createBasicEmployeeRecordAction(formData: FormData) {
  const basicRecord = new FormData();
  for (const name of ["legalFirstName", "middleName", "lastName", "preferredName", "personalEmail", "phone", "hireDate"]) {
    const value = formData.get(name);
    if (typeof value === "string") basicRecord.set(name, value);
  }
  basicRecord.set("employmentStatus", "DRAFT");
  await createEmployeeAction(basicRecord);
  redirect("/hr/admin/employees");
}
