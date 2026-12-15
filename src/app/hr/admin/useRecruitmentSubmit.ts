"use client";

import { startTransition, useEffect, useRef, type FormEvent } from "react";

// React resets uncontrolled form controls on a resolved action, even if the
// action returned validation errors. Reset only after the server confirms a save.
export function useRecruitmentSubmit(dispatch: (data: FormData) => void, pending: boolean, state: { status: string }) {
  const submitted = useRef<HTMLFormElement | null>(null);
  useEffect(() => {
    if (state.status === "success") submitted.current?.reset();
    submitted.current = null;
  }, [state]);

  return (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    submitted.current = event.currentTarget;
    const data = new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter);
    startTransition(() => dispatch(data));
  };
}
