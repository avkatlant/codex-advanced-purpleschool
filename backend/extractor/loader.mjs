import { pathToFileURL } from "node:url";
import { createService } from "./service.mjs";
import { extract, validateExtraction } from "./extract.mjs";
import { createSlots } from "./slots.mjs";
import { FetchError } from "./policy.mjs";
import { renderArticle } from "./browser-client.mjs";
import { loadBytes } from "./load.mjs";

export function createLoader(proxyOrigin = "http://fetch-egress:8081", {render = renderArticle} = {}) {
  const slots = createSlots("extract");
  const load = (input, signal) => loadBytes(input, signal, proxyOrigin);
  return createService({
    "/load": load,
    "/extract": async (input, signal, onFinished) => {
      validateExtraction(input);
      const release = await slots.acquire(signal);
      // Include response backpressure: retain at most one serialized image result.
      onFinished(release);
      signal.throwIfAborted();
      if (Date.parse(input.deadline) <= Date.now()) throw new FetchError("deadline_exceeded");
      slots.stage("loading");
      const loaded = await load(input, signal);
      slots.stage("extracting");
      return await extract(input, loaded, signal, proxyOrigin, render);
    },
  }, undefined, {maxActive:3});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  createLoader().listen(8080, "0.0.0.0");
