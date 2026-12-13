import { requirePermission } from "@/lib/hr/permissions/authorize";
import { createBasicEmployeeRecordAction } from "./actions";

export default async function NewEmployeePage() {
  await requirePermission("employee.create");
  return <main>
    <h1 className="text-3xl font-bold">Create employee record</h1>
    <p className="mt-2 text-slate-600">Save a draft employee record. Account access is managed separately.</p>
    <form action={createBasicEmployeeRecordAction} className="mt-6 grid gap-3 sm:grid-cols-2">
      <label>Legal first name<input className="input w-full" name="legalFirstName" maxLength={80} required /></label>
      <label>Last name<input className="input w-full" name="lastName" maxLength={80} required /></label>
      <label>Middle name<input className="input w-full" name="middleName" maxLength={80} /></label>
      <label>Preferred name<input className="input w-full" name="preferredName" maxLength={80} /></label>
      <label>Personal email<input className="input w-full" name="personalEmail" type="email" maxLength={180} /></label>
      <label>Phone<input className="input w-full" name="phone" type="tel" maxLength={40} /></label>
      <label>Hire date<input className="input w-full" name="hireDate" type="date" required /></label>
      <button className="btn btn-primary">Save employee draft</button>
    </form>
  </main>;
}
