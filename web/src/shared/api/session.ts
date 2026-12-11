import "server-only";
import { cookies } from "next/headers";

export async function getSession(): Promise<{
  id: string;
  email: string;
} | null> {
  const token = (await cookies()).get("session")?.value;
  if (!token) return null;

  const response = await fetch(
    new URL("/v1/me", process.env.API_ORIGIN ?? "http://127.0.0.1:8080"),
    {
      headers: { Cookie: `session=${token}` },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (response.status === 401) return null;
  if (!response.ok) throw new Error("Session lookup failed");
  const user = await response.json();
  if (typeof user?.id !== "string" || typeof user?.email !== "string") {
    throw new Error("Invalid session response");
  }
  return { id: user.id, email: user.email };
}
