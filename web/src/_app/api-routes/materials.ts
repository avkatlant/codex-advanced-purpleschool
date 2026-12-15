export async function forwardMaterials(request: Request, suffix = "") {
  const headers = { "Cache-Control": "no-store" };
  if (["POST", "DELETE"].includes(request.method)) {
    const expected = new URL(request.url);
    expected.host = request.headers.get("host") ?? expected.host;
    if (request.headers.get("origin") !== expected.origin) {
      return Response.json(
        { code: "invalid_origin" },
        { status: 403, headers },
      );
    }
  }
  const apiURL = new URL(
    `/v1/materials${suffix}`,
    process.env.API_ORIGIN ?? "http://127.0.0.1:8080",
  );
  try {
    const response = await fetch(apiURL, {
      method: request.method,
      headers: {
        Cookie: request.headers.get("cookie") ?? "",
        "Content-Type":
          request.headers.get("content-type") ?? "application/json",
        // The browser origin is verified above; the internal request has the API's origin.
        Origin: apiURL.origin,
      },
      body: request.method === "POST" ? request.body : undefined,
      duplex: "half",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]),
    } as RequestInit);
    return new Response(response.body, {
      status: response.status,
      headers: {
        ...headers,
        "Content-Type":
          response.headers.get("content-type") ?? "application/json",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return Response.json({ code: "api_unavailable" }, { status: 502, headers });
  }
}
