import { parentPort, workerData } from "node:worker_threads";
import { extractHTML } from "./parse.mjs";
import { FetchError } from "./policy.mjs";

try {
  parentPort.postMessage({
    result: extractHTML(workerData.loaded, workerData.limits),
  });
} catch (error) {
  parentPort.postMessage({
    code: error instanceof FetchError ? error.code : "processing_failed",
  });
}
