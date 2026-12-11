"use client";

import { submitCredentials } from "@/shared/api";
import { CredentialsForm } from "@/shared/ui/credentials";
import { getLoginError, validateLogin } from "../model/login";

export function LoginForm() {
  return (
    <CredentialsForm
      title="Войти в аккаунт"
      description="Введите электронную почту и пароль."
      submitLabel="Войти"
      pendingLabel="Входим…"
      successTitle="Вы вошли"
      successDescription={(email) => (
        <>
          Вы вошли с адресом <strong>{email}</strong>.
        </>
      )}
      passwordAutocomplete="current-password"
      alternate={{
        prompt: "Нет аккаунта?",
        label: "Зарегистрироваться",
        href: "/register",
      }}
      validate={validateLogin}
      submit={async (credentials) => {
        const result = await submitCredentials(
          "/api/auth/login",
          200,
          credentials,
        );
        if (result.ok) window.location.replace("/");
        return result;
      }}
      errorFor={getLoginError}
    />
  );
}
