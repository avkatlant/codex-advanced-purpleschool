export type Credentials = { email: string; password: string };

export type CredentialsResult =
  { ok: true; email: string } | { ok: false; code?: string };

export async function submitCredentials(
  endpoint: string,
  successStatus: number,
  credentials: Credentials,
): Promise<CredentialsResult> {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(credentials),
  });

  const body: { email?: unknown; code?: unknown } | null =
    await response.json();

  if (
    response.status === successStatus &&
    typeof body?.email === "string" &&
    body.email
  ) {
    return { ok: true, email: body.email };
  }

  return {
    ok: false,
    code: typeof body?.code === "string" ? body.code : undefined,
  };
}
