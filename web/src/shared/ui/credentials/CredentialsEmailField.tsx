import type { RefObject } from "react";
import styles from "./credentials.module.css";

type CredentialsEmailFieldProps = {
  inputRef: RefObject<HTMLInputElement | null>;
  error?: string;
  pending: boolean;
  onChange: () => void;
};

export function CredentialsEmailField({
  inputRef,
  error,
  pending,
  onChange,
}: CredentialsEmailFieldProps) {
  return (
    <div className={styles.field}>
      <label htmlFor="credentials-email">Электронная почта</label>
      <input
        ref={inputRef}
        className={styles.input}
        id="credentials-email"
        name="email"
        type="text"
        inputMode="email"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        placeholder="name@example.com"
        required
        readOnly={pending}
        onChange={onChange}
        aria-invalid={Boolean(error) || undefined}
        aria-describedby={error ? "credentials-email-error" : undefined}
      />
      {error && (
        <p id="credentials-email-error" className={styles.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
