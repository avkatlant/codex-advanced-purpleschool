import { parentPort, workerData } from "node:worker_threads";
import { extractHTML } from "./parse.mjs";
import { saveImages } from "./images.mjs";
import { loadBytes } from "./load.mjs";
import { FetchError } from "./policy.mjs";

try {
  parentPort.postMessage({
    result: await saveImages(
      extractHTML(
        workerData.loaded,
        workerData.input.limits,
        workerData.input.material_id,
        workerData.input.attempt_no,
      ),
      (url) =>
        loadBytes(
          { url, kind: "image", deadline: workerData.input.deadline },
          AbortSignal.timeout(
            Math.max(1, Date.parse(workerData.input.deadline) - Date.now()),
          ),
          workerData.proxyOrigin,
        ),
    ),
  });
} catch (error) {
  parentPort.postMessage({
    code: error instanceof FetchError ? error.code : "processing_failed",
  });
}
