import type { CredentialsError } from "@/shared/ui/credentials";

export const minimumPasswordLength = 8;

const registrationErrors: Partial<Record<string, CredentialsError>> = {
  invalid_email: {
    field: "email",
    message: "Проверьте адрес электронной почты.",
  },
  invalid_password: {
    field: "password",
    message: `Введите минимум ${minimumPasswordLength} символов.`,
  },
  email_already_registered: {
    field: "email",
    message: "Этот адрес уже зарегистрирован.",
  },
  invalid_json: {
    message:
      "Не удалось отправить данные. Проверьте поля и попробуйте ещё раз.",
  },
};

export function getRegistrationError(code?: string): CredentialsError {
  return (
    (code &&
      Object.hasOwn(registrationErrors, code) &&
      registrationErrors[code]) || {
      message: "Не удалось создать аккаунт. Попробуйте ещё раз чуть позже.",
    }
  );
}
