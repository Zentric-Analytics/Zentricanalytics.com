"use client";

import { useState } from "react";

type Department = { id: string; name: string };
type Position = { id: string; departmentId: string; name: string };

export function VacancyOrganizationFields({ departments, positions }: { departments: Department[]; positions: Position[] }) {
  const [departmentId, setDepartmentId] = useState("");
  const [title, setTitle] = useState("");
  const [titleEdited, setTitleEdited] = useState(false);
  const options = positions.filter(position => position.departmentId === departmentId);
  return <>
    <label className="text-sm font-semibold">Department<select className="input mt-1 w-full" name="departmentId" value={departmentId} onChange={event => { setDepartmentId(event.target.value); setTitleEdited(false); }}><option value="">Legacy vacancy without placement</option>{departments.map(department => <option key={department.id} value={department.id}>{department.name}</option>)}</select></label>
    <label className="text-sm font-semibold">Job position
      <PositionSelect key={departmentId} options={options} onSelect={position => { if (!titleEdited || !title.trim()) setTitle(position?.name ?? ""); }} />
    </label>
    <label className="text-sm font-semibold">Public vacancy title<input className="input mt-1 w-full" name="title" value={title} onChange={event => { setTitle(event.target.value); setTitleEdited(true); }} placeholder="Defaults from selected job position" maxLength={160} required /></label>
    <p className="text-xs text-slate-500 md:col-span-2">The public title may be tailored for an advertisement. The selected job position remains the underlying organizational role.</p>
  </>;
}

function PositionSelect({ options, onSelect }: { options: Position[]; onSelect: (position: Position | null) => void }) {
  const [value, setValue] = useState("");
  return <select className="input mt-1 w-full" name="jobPositionId" value={value} onChange={event => { setValue(event.target.value); onSelect(options.find(position => position.id === event.target.value) ?? null); }} required={options.length > 0}>
    <option value="">Select an active position</option>{options.map(position => <option key={position.id} value={position.id}>{position.name}</option>)}
  </select>;
}
