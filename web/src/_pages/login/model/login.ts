import type { Credentials } from "@/shared/api";
import type { CredentialsError } from "@/shared/ui/credentials";

const emailError: CredentialsError = {
  field: "email",
  message: "Проверьте адрес электронной почты.",
};

const passwordError: CredentialsError = {
  field: "password",
  message: "Введите пароль.",
};

export function validateLogin({
  email,
  password,
}: Credentials): CredentialsError | undefined {
  if (!email) return emailError;
  if (!password) return passwordError;
}

export function getLoginError(code?: string): CredentialsError {
  switch (code) {
    case "invalid_email":
      return emailError;
    case "invalid_password":
      return passwordError;
    case "invalid_credentials":
      return {
        message:
          "Неверная электронная почта или пароль. Проверьте данные и попробуйте ещё раз.",
      };
    case "invalid_json":
      return { message: "Не удалось отправить данные. Попробуйте ещё раз." };
    default:
      return { message: "Не удалось войти. Попробуйте ещё раз чуть позже." };
  }
}
