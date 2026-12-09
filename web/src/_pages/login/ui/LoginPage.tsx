import { CredentialsLayout } from "@/shared/ui/credentials";
import { LoginForm } from "./LoginForm";

export function LoginPage() {
  return (
    <CredentialsLayout>
      <LoginForm />
    </CredentialsLayout>
  );
}
