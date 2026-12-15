"use client";

import { useState } from "react";
import { classifyLegacyVacancyAction } from "./actions";

type Position = { id: string; departmentId: string; name: string; departmentName: string };
export function LegacyVacancyClassificationForm({ vacancyId, positions }: { vacancyId: string; positions: Position[] }) {
  const [positionId, setPositionId] = useState("");
  const selected = positions.find(position => position.id === positionId);
  return <form action={classifyLegacyVacancyAction} className="mt-3 grid gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 md:grid-cols-[1fr_1fr_auto] md:items-end">
    <input type="hidden" name="vacancyId" value={vacancyId} />
    <input type="hidden" name="departmentId" value={selected?.departmentId ?? ""} />
    <label className="text-sm font-semibold">Classify under active position<select className="input mt-1 w-full" name="jobPositionId" value={positionId} onChange={event => setPositionId(event.target.value)} required><option value="">Choose a department and position</option>{positions.map(position => <option key={position.id} value={position.id}>{position.departmentName} · {position.name}</option>)}</select></label>
    <label className="text-sm font-semibold">Reason for administrative classification<input className="input mt-1 w-full" name="reason" minLength={10} maxLength={500} required /></label>
    <button className="btn btn-secondary" disabled={!selected}>Classify record</button>
  </form>;
}
