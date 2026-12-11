import http from "node:http";
import { pathToFileURL } from "node:url";
import { FetchError, parseTarget } from "./policy.mjs";
import { createService, readBytes, statuses } from "./service.mjs";
import { extract, validateExtraction } from "./extract.mjs";

export function createLoader(proxyOrigin = "http://fetch-egress:8081") {
  const load = async (input, signal) => {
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
      req.end(JSON.stringify({ url: input.url, deadline: input.deadline }));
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
  };
  return createService({
    "/load": load,
    "/extract": async (input, signal) => {
      validateExtraction(input);
      const loaded = await load(input, signal);
      return extract(input, loaded, signal);
    },
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  createLoader().listen(8080, "0.0.0.0");
