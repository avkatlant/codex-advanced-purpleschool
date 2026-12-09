import { useRef, useState, type FormEvent } from "react";
import type { Credentials, CredentialsResult } from "@/shared/api";

export type CredentialsError = {
  field?: "email" | "password";
  message: string;
};

export type CredentialsSubmissionOptions = {
  validate: (credentials: Credentials) => CredentialsError | undefined;
  submit: (credentials: Credentials) => Promise<CredentialsResult>;
  errorFor: (code?: string) => CredentialsError;
};

type ErrorTarget = NonNullable<CredentialsError["field"]> | "form";

type FormFeedback = {
  errors: Partial<Record<ErrorTarget, string>>;
  focus?: ErrorTarget;
};

export function useCredentialsSubmission({
  validate,
  submit,
  errorFor,
}: CredentialsSubmissionOptions) {
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<FormFeedback>({ errors: {} });
  const [confirmedEmail, setConfirmedEmail] = useState<string>();
  const submitting = useRef(false);

  function showError(error: CredentialsError) {
    const target = error.field ?? "form";
    setFeedback(({ errors }) => ({
      errors: { ...errors, [target]: error.message },
      focus: target,
    }));
  }

  function clearError(target: ErrorTarget) {
    setFeedback((current) => {
      if (!current.errors[target]) return current;

      const errors = { ...current.errors };
      delete errors[target];
      return { errors };
    });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;

    const data = new FormData(event.currentTarget);
    const email = String(data.get("email") ?? "").trim();
    const password = String(data.get("password") ?? "");
    clearError("form");

    const validationError = validate({ email, password });
    if (validationError) {
      showError(validationError);
      return;
    }

    submitting.current = true;
    setPending(true);

    try {
      const result = await submit({ email, password });
      if (result.ok) {
        setConfirmedEmail(result.email);
      } else {
        showError(errorFor(result.code));
      }
    } catch {
      showError(errorFor());
    } finally {
      setPending(false);
      submitting.current = false;
    }
  }

  return { confirmedEmail, pending, feedback, clearError, handleSubmit };
}
