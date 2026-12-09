"use client";

import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";
import { CredentialsEmailField } from "./CredentialsEmailField";
import { CredentialsPasswordField } from "./CredentialsPasswordField";
import {
  useCredentialsSubmission,
  type CredentialsSubmissionOptions,
} from "./use-credentials-submission";
import styles from "./credentials.module.css";

export type { CredentialsError } from "./use-credentials-submission";

type CredentialsFormProps = CredentialsSubmissionOptions & {
  title: string;
  description: string;
  submitLabel: string;
  pendingLabel: string;
  successTitle: string;
  successDescription: (email: string) => ReactNode;
  passwordAutocomplete: "current-password" | "new-password";
  passwordHint?: string;
  alternate: { prompt: string; label: string; href: string };
};

export function CredentialsForm(props: CredentialsFormProps) {
  const { confirmedEmail, pending, feedback, clearError, handleSubmit } =
    useCredentialsSubmission(props);
  const emailInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const formError = useRef<HTMLParagraphElement>(null);
  const formActions = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (confirmedEmail) {
      heading.current?.focus();
    }
  }, [confirmedEmail]);

  useEffect(() => {
    if (feedback.focus === "email") emailInput.current?.focus();
    if (feedback.focus === "password") passwordInput.current?.focus();
    if (feedback.focus === "form") {
      formError.current?.focus({ preventScroll: true });
      formActions.current?.scrollIntoView({ block: "nearest" });
    }
  }, [feedback]);

  const {
    email: emailError,
    password: passwordError,
    form: generalError,
  } = feedback.errors;

  return (
    <div className={styles.content}>
      <div className={styles.heading}>
        <h1
          ref={heading}
          id="credentials-heading"
          tabIndex={confirmedEmail ? -1 : undefined}
          aria-describedby={
            confirmedEmail ? "credentials-description" : undefined
          }
        >
          {confirmedEmail ? props.successTitle : props.title}
        </h1>
        <p id="credentials-description">
          {confirmedEmail
            ? props.successDescription(confirmedEmail)
            : props.description}
        </p>
      </div>
      <span className={styles.visuallyHidden} role="status">
        {pending ? props.pendingLabel : ""}
      </span>

      {confirmedEmail ? (
        <Link href="/" className={styles.primary}>
          На главную <span aria-hidden="true">→</span>
        </Link>
      ) : (
        <form className={styles.form} method="post" onSubmit={handleSubmit}>
          <CredentialsEmailField
            inputRef={emailInput}
            error={emailError}
            pending={pending}
            onChange={() => clearError("email")}
          />

          <CredentialsPasswordField
            inputRef={passwordInput}
            error={passwordError}
            hint={props.passwordHint}
            autoComplete={props.passwordAutocomplete}
            pending={pending}
            onChange={() => clearError("password")}
          />

          <div className={styles.actions} ref={formActions}>
            {generalError && (
              <p
                ref={formError}
                className={styles.error}
                role="alert"
                tabIndex={-1}
              >
                {generalError}
              </p>
            )}
            <button
              type="submit"
              className={styles.primary}
              aria-disabled={pending || undefined}
            >
              {pending ? props.pendingLabel : props.submitLabel}
              <span aria-hidden="true">→</span>
            </button>
          </div>
          <p className={styles.alternate}>
            {props.alternate.prompt}{" "}
            <Link href={props.alternate.href}>{props.alternate.label}</Link>
          </p>
        </form>
      )}
    </div>
  );
}
