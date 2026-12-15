import { pathToFileURL } from "node:url";
import { createService } from "./service.mjs";
import { extract, validateExtraction } from "./extract.mjs";
import { FetchError } from "./policy.mjs";
import { loadBytes } from "./load.mjs";

export function createLoader(proxyOrigin = "http://fetch-egress:8081") {
  let extracting = false;
  const load = (input, signal) => loadBytes(input, signal, proxyOrigin);
  return createService({
    "/load": load,
    "/extract": async (input, signal) => {
      validateExtraction(input);
      // One bounded image result at a time fits the parent process heap.
      if (extracting) throw new FetchError("busy");
      extracting = true;
      try {
        const loaded = await load(input, signal);
        return await extract(input, loaded, signal, proxyOrigin);
      } finally {
        extracting = false;
      }
    },
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  createLoader().listen(8080, "0.0.0.0");
