"use client";

import { submitCredentials } from "@/shared/api";
import { CredentialsForm } from "@/shared/ui/credentials";
import {
  getRegistrationError,
  minimumPasswordLength,
} from "../model/registration";

export function RegistrationForm() {
  return (
    <CredentialsForm
      title="Создать аккаунт"
      description="Укажите электронную почту и придумайте пароль."
      submitLabel="Зарегистрироваться"
      pendingLabel="Создаём аккаунт…"
      successTitle="Аккаунт создан"
      successDescription={(email) => (
        <>
          Вы зарегистрировались с адресом <strong>{email}</strong>.
        </>
      )}
      passwordAutocomplete="new-password"
      passwordHint={`Минимум ${minimumPasswordLength} символов`}
      alternate={{
        prompt: "Уже есть аккаунт?",
        label: "Войти",
        href: "/login",
      }}
      validate={({ email, password }) => {
        if (!email) return getRegistrationError("invalid_email");
        if (Array.from(password).length < minimumPasswordLength)
          return getRegistrationError("invalid_password");
      }}
      submit={(credentials) =>
        submitCredentials("/api/auth/register", 201, credentials)
      }
      errorFor={getRegistrationError}
    />
  );
}
