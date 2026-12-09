export function forwardRegistration(request: Request) {
  return forwardCredentials(request, "/v1/auth/register");
}

export function forwardLogin(request: Request) {
  return forwardCredentials(request, "/v1/auth/login");
}

async function forwardCredentials(request: Request, path: string) {
  const contentType = request.headers
    .get("content-type")
    ?.split(";", 1)[0]
    .trim()
    .toLowerCase();

  if (contentType !== "application/json" || !request.body) {
    return Response.json({ code: "invalid_json" }, { status: 400 });
  }

  const apiOrigin = process.env.API_ORIGIN ?? "http://127.0.0.1:8080";
  const options = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: request.body,
    duplex: "half",
    redirect: "error",
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]),
  } as const;

  try {
    const response = await fetch(new URL(path, apiOrigin), options);

    const headers = new Headers({
      "Content-Type":
        response.headers.get("content-type") ?? "application/json",
      "Cache-Control": "no-store",
    });
    for (const cookie of response.headers.getSetCookie()) {
      headers.append("Set-Cookie", cookie);
    }

    return new Response(response.body, { status: response.status, headers });
  } catch {
    return Response.json({ code: "api_unavailable" }, { status: 502 });
  }
}
