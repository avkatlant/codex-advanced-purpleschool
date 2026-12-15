import http from "node:http";
import { FetchError, parseTarget } from "./policy.mjs";
import { readBytes, statuses } from "./service.mjs";

export async function loadBytes(
  input,
  signal,
  proxyOrigin = "http://fetch-egress:8081",
) {
  parseTarget(input.url);
  const response = await new Promise((resolve, reject) => {
    const req = http.request(
      new URL("/fetch", proxyOrigin),
      {
        method: "POST",
        agent: false,
        signal,
        headers: { "Content-Type": "application/json" },
      },
      resolve,
    );
    req.once("error", reject);
    req.end(
      JSON.stringify({
        url: input.url,
        deadline: input.deadline,
        kind: input.kind,
      }),
    );
  });
  let result;
  try {
    result = JSON.parse(
      (await readBytes(response, 8 * 1024 * 1024)).toString(),
    );
  } catch {
    throw new FetchError("fetch_failed");
  }
  if (response.statusCode !== 200)
    throw new FetchError(
      Object.hasOwn(statuses, result.code) ? result.code : "fetch_failed",
    );
  return result;
}
