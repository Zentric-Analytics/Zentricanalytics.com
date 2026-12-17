'use client';

import { useId, useLayoutEffect, useReducer, useRef, type ComponentPropsWithoutRef } from 'react';
import styles from './recruitment-form.module.css';

export type RecruitmentErrors = Record<string, string | undefined>;
export type RecruitmentValidator = (form: HTMLFormElement, submitter: HTMLElement | null) => RecruitmentErrors;

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
type FormProps = ComponentPropsWithoutRef<'form'> & {
  validate?: RecruitmentValidator;
  serverErrors?: RecruitmentErrors;
  preserveOnReset?: boolean;
};

function isVisible(node: HTMLElement, cache: Map<HTMLElement, boolean>): boolean {
  const cached = cache.get(node);
  if (cached !== undefined) return cached;
  const style = getComputedStyle(node);
  const visible = style.display !== 'none' && style.visibility !== 'hidden' &&
    (!node.parentElement || isVisible(node.parentElement, cache));
  cache.set(node, visible);
  return visible;
}

function isActive(field: Field, cache: Map<HTMLElement, boolean>) {
  if (field.type === 'hidden' || field.matches(':disabled') || field.closest('[hidden], [inert], [aria-hidden=true]')) return false;
  // getClientRects would also exclude controls in closed <details>, which we can reveal.
  return isVisible(field, cache);
}

function fieldError(field: Field) {
  const value = field.value.trim();
  if (field.validity.badInput) return 'Enter a valid value.';
  if (field instanceof HTMLInputElement && field.type === 'file') {
    if (field.required && !field.files?.length) return 'Choose the required file.';
    if (field.files?.[0]?.size === 0) return 'Choose a file that is not empty.';
    return;
  }
  if (field.validity.valueMissing || (field.required && !value && !(field instanceof HTMLSelectElement && field.multiple))) {
    if (field.type === 'checkbox') return 'Tick this box to confirm.';
    if (field instanceof HTMLSelectElement || field.type === 'radio') return 'Select an option.';
    if (field.type.startsWith('date')) return 'Enter a valid date.';
    return 'Complete this field.';
  }
  if (value && !(field instanceof HTMLSelectElement)) {
    if (field.minLength > 0 && value.length < field.minLength) return `Enter at least ${field.minLength} characters.`;
    if (field.maxLength >= 0 && value.length > field.maxLength) return `Use at most ${field.maxLength} characters.`;
  }
  if (!field.validity.valid) return field.validationMessage || 'Check the format of this value.';
}

function reveal(field: Field) {
  for (let parent = field.parentElement; parent; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
}

// Controls are supplied by server components as well as client forms. Only own the
// added descriptions and ARIA references; never clone controls or copy their values.
function showErrors(form: HTMLFormElement, errors: RecruitmentErrors, id: string, focus: boolean) {
  const controls = form.querySelectorAll<Field>('input[name], select[name], textarea[name]');
  const groups = new Map<string, Field[]>();
  const visibility = new Map<HTMLElement, boolean>();
  for (const field of controls) {
    if ((!field.willValidate && !errors[field.name]) || !isActive(field, visibility)) continue;
    const group = groups.get(field.name) ?? [];
    group.push(field);
    groups.set(field.name, group);
  }
  const cleanup: (() => void)[] = [];
  let first: Field | undefined;
  for (const [name, group] of groups) {
    const invalid = group.find(fieldError);
    const error = errors[name] || (invalid && fieldError(invalid));
    if (!error) continue;
    first ??= group[0];
    const message = document.createElement('span');
    message.id = `${id}-error-${cleanup.length}`;
    message.textContent = error;
    message.className = styles.error;
    const last = group[group.length - 1];
    const anchor = ['checkbox', 'radio'].includes(last.type)
      ? last.closest('label') ?? last
      : last.type === 'file' && last.labels?.[0]?.htmlFor ? last.labels[0] : last;
    anchor.after(message);
    cleanup.push(() => message.remove());
    for (const field of group) {
      if (focus) reveal(field);
      const describedBy = field.getAttribute('aria-describedby');
      const previousInvalid = field.getAttribute('aria-invalid');
      field.setAttribute('aria-invalid', 'true');
      field.setAttribute('aria-describedby', [describedBy, message.id].filter(Boolean).join(' '));
      cleanup.push(() => {
        if (previousInvalid) field.setAttribute('aria-invalid', previousInvalid);
        else field.removeAttribute('aria-invalid');
        if (describedBy) field.setAttribute('aria-describedby', describedBy);
        else field.removeAttribute('aria-describedby');
      });
    }
  }
  if (first && focus) {
    first.focus({ preventScroll: true });
    first.scrollIntoView?.({ block: 'center', inline: 'nearest' });
  }
  return { valid: !first, clear: () => cleanup.forEach(remove => remove()) };
}

export function RecruitmentForm({ validate, serverErrors, preserveOnReset, onChange, onSubmit, onClick, className, ...props }: FormProps) {
  const id = useId();
  const [, revalidate] = useReducer((n: number) => n + 1, 0);
  const ref = useRef<HTMLFormElement>(null);
  const attempt = useRef<{ submitter: HTMLElement | null; errors: RecruitmentErrors } | null>(null);
  const clear = useRef<() => void>(() => {});
  const selectedUploads = useRef<string[]>([]);

  const check = (form: HTMLFormElement, focus: boolean) => {
    const current = attempt.current;
    if (!current) return true;
    clear.current();
    const result = showErrors(form, { ...validate?.(form, current.submitter), ...current.errors }, id, focus);
    clear.current = result.clear;
    return result.valid;
  };

  useLayoutEffect(() => {
    // Retain native validation before hydration and for non-JavaScript submissions.
    const form = ref.current!;
    form.noValidate = true;
    // React resets uncontrolled values during the commit, when synthetic
    // onReset listeners are suspended. Keep the live inputs and FileList.
    const keepValues = (event: Event) => event.preventDefault();
    if (preserveOnReset) form.addEventListener('reset', keepValues);
    return () => {
      form.removeEventListener('reset', keepValues);
      clear.current();
    };
  }, [preserveOnReset]);
  const lastErrors = useRef<RecruitmentErrors | undefined>(undefined);
  useLayoutEffect(() => {
    const received = serverErrors !== lastErrors.current;
    lastErrors.current = serverErrors;
    if (received && serverErrors && Object.values(serverErrors).some(Boolean)) {
      const errors = { ...serverErrors };
      for (const name of selectedUploads.current) {
        const field = ref.current?.elements.namedItem(name);
        if (field instanceof HTMLInputElement && !field.files?.length) {
          errors[name] = [errors[name], 'Select this file again before resubmitting.'].filter(Boolean).join(' ');
        }
      }
      attempt.current = { submitter: attempt.current?.submitter ?? null, errors };
    }
    // Re-evaluate after a conditional field was added, hidden or disabled.
    if (ref.current && attempt.current) check(ref.current, received);
  });

  const { children, ...formProps } = props;
  return <form {...formProps} className={`${styles.form} ${className ?? ''}`} ref={ref}
    onChange={event => {
      onChange?.(event);
      if (!attempt.current) return;
      delete attempt.current.errors[(event.target as Field).name];
      revalidate();
    }}
    onClick={event => {
      onClick?.(event);
      const button = (event.target as Element).closest<HTMLElement>('button[type=button][data-show-errors]');
      if (button) {
        attempt.current = { submitter: button, errors: {} };
        check(event.currentTarget, true);
      }
    }}
    onSubmit={event => {
      attempt.current = { submitter: (event.nativeEvent as SubmitEvent).submitter, errors: {} };
      if (!check(event.currentTarget, true)) {
        event.preventDefault();
        return;
      }
      attempt.current = null;
      if (preserveOnReset) {
        selectedUploads.current = Array.from(event.currentTarget.querySelectorAll<HTMLInputElement>('input[type=file][name]:enabled'))
          .filter(field => field.files?.length).map(field => field.name);
      }
      onSubmit?.(event);
    }}
  >{serverErrors?._form && <p role="alert" className={styles.error}>{serverErrors._form}</p>}{children}</form>;
}
