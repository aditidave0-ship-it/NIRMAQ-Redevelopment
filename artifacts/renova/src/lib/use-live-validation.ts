import { useCallback, useMemo, useState, type FocusEvent, type FormEvent } from "react";
import { isFormValid, type FieldErrors } from "./validation";

/**
 * Live form validation state (21 Dec 2026).
 *
 * Validation runs on every render from the current values, so errors
 * appear/clear as the user types and `isValid` can disable submit
 * until every required field is valid. An error is only *shown* once
 * its field has been touched (blurred) or a submit was attempted, so
 * users are not shouted at before they have finished a field; once
 * shown, it updates live on each keystroke.
 */
export function useLiveValidation<T>(
  values: T,
  validate: (values: T) => FieldErrors,
  honeypot?: unknown,
) {
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [attempted, setAttempted] = useState(false);

  const allErrors = useMemo(() => validate(values), [values, validate]);
  const valid = isFormValid(allErrors, honeypot);

  const errors = useMemo<FieldErrors>(() => {
    if (attempted) return allErrors;
    const visible: FieldErrors = {};
    for (const [field, message] of Object.entries(allErrors))
      if (touched.has(field)) visible[field] = message;
    return visible;
  }, [allErrors, touched, attempted]);

  const markTouched = useCallback((field: string) => {
    if (!field) return;
    setTouched((current) =>
      current.has(field) ? current : new Set(current).add(field),
    );
  }, []);

  /** Attach to the <form>: marks fields touched as they lose focus. */
  const onBlurCapture = useCallback(
    (event: FocusEvent<HTMLFormElement>) => {
      const target = event.target as HTMLElement;
      const field =
        target.getAttribute?.("name") ?? target.getAttribute?.("data-field");
      if (field) markTouched(field);
    },
    [markTouched],
  );

  /** Attach to the <form>: checkbox/select changes count as touched at once. */
  const onChangeCapture = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      const target = event.target as HTMLInputElement;
      if (
        target.name &&
        (target.type === "checkbox" ||
          target.type === "radio" ||
          target.tagName === "SELECT")
      )
        markTouched(target.name);
    },
    [markTouched],
  );

  const markAllTouched = useCallback(() => setAttempted(true), []);
  const resetLiveValidation = useCallback(() => {
    setTouched(new Set());
    setAttempted(false);
  }, []);

  return {
    /** Errors to display now (touched fields, or all after submit attempt). */
    errors,
    /** Every current error, regardless of touched state. */
    allErrors,
    /** True only when all fields are valid and the honeypot is empty. */
    isValid: valid,
    touched,
    markTouched,
    markAllTouched,
    onBlurCapture,
    onChangeCapture,
    resetLiveValidation,
  };
}
