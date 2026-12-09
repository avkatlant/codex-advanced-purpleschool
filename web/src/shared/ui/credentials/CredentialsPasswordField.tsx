import { useState, type RefObject } from "react";
import styles from "./credentials.module.css";

type CredentialsPasswordFieldProps = {
  inputRef: RefObject<HTMLInputElement | null>;
  error?: string;
  hint?: string;
  autoComplete: "current-password" | "new-password";
  pending: boolean;
  onChange: () => void;
};

export function CredentialsPasswordField({
  inputRef,
  error,
  hint,
  autoComplete,
  pending,
  onChange,
}: CredentialsPasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  const errorDescription = error ? "credentials-password-error" : undefined;
  const hintDescription = hint ? "credentials-password-hint" : undefined;

  return (
    <div className={styles.field}>
      <label htmlFor="credentials-password">Пароль</label>
      <div className={styles.password}>
        <input
          ref={inputRef}
          className={styles.input}
          id="credentials-password"
          name="password"
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          autoCapitalize="none"
          spellCheck={false}
          required
          readOnly={pending}
          onChange={onChange}
          aria-invalid={Boolean(error) || undefined}
          aria-describedby={errorDescription ?? hintDescription}
        />
        <button
          className={styles.visibility}
          type="button"
          aria-controls="credentials-password"
          onClick={() => setVisible((previous) => !previous)}
        >
          {visible ? "Скрыть" : "Показать"}
        </button>
      </div>
      {error ? (
        <p
          id="credentials-password-error"
          className={styles.error}
          role="alert"
        >
          {error}
        </p>
      ) : (
        hint && (
          <p id="credentials-password-hint" className={styles.hint}>
            {hint}
          </p>
        )
      )}
    </div>
  );
}
