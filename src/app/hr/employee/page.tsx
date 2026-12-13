import Link from "next/link";
import { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";

export default async function EmployeeDashboard() {
  const { user } = await requireAuthenticatedUser();
  const name = user.employee?.preferredName ?? user.employee?.legalFirstName ?? user.email;
  return <>
    <h1 className="text-3xl font-bold">My HR dashboard</h1>
    <p className="mt-2 text-slate-600">Welcome, {name}.</p>
    <div className="mt-5 flex flex-wrap gap-3">
      <Link className="btn btn-primary inline-flex" href="/hr/employee/profile">My profile</Link>
      <Link className="btn btn-secondary inline-flex" href="/hr/security">Account security</Link>
    </div>
  </>;
}
