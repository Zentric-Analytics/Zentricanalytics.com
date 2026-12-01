"use client";

import { useActionState, useEffect, useRef, useState } from 'react';
import { createDepartmentWithStateAction, type DepartmentCreateState } from './actions';

const initialState: DepartmentCreateState = { status: 'idle' };
export function CreateDepartmentForm() {
  const [state, action, pending] = useActionState(createDepartmentWithStateAction, initialState);
  const [draft, setDraft] = useState({ code: '', name: '', description: '' });
  const feedback = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (state.status === 'success') setDraft({ code: '', name: '', description: '' });
    if (state.status === 'error') feedback.current?.focus();
  }, [state]);
  return <form action={action} className="hr-form-grid" aria-busy={pending}>
    <label>Code<input className="input" name="code" required maxLength={32} value={draft.code} onChange={event => setDraft({ ...draft, code: event.target.value })} aria-invalid={!!state.errors?.code} aria-describedby="department-code-help department-code-error"/><small id="department-code-help">2-32 letters, numbers, hyphens or underscores.</small><span id="department-code-error">{state.errors?.code}</span></label>
    <label>Department name<input className="input" name="name" required maxLength={120} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} aria-invalid={!!state.errors?.name} aria-describedby="department-name-error"/><span id="department-name-error">{state.errors?.name}</span></label>
    <label className="hr-field-span">Description<textarea className="input" name="description" maxLength={500} value={draft.description} onChange={event => setDraft({ ...draft, description: event.target.value })} aria-invalid={!!state.errors?.description} aria-describedby="department-description-error"/><span id="department-description-error">{state.errors?.description}</span></label>
    <button className="btn btn-primary hr-field-action" disabled={pending}>{pending ? 'Creating department...' : 'Create department'}</button>
    <p ref={feedback} tabIndex={-1} className="hr-field-span" role={state.status === 'error' ? 'alert' : 'status'} aria-live="polite">{state.message}</p>
  </form>;
}
