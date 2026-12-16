import { Worker } from "node:worker_threads";
import { createHash } from "node:crypto";
import { FetchError } from "./policy.mjs";
import { MAX_HTML, statuses } from "./service.mjs";

const maxima = {
  html_bytes: MAX_HTML,
  dom_nodes: 20000,
  output_bytes: 1048576,
};
export function validateExtraction(input) {
  if (
    input.protocol_version !== 1 ||
    typeof input.material_id !== "string" ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(input.material_id) ||
    !Number.isSafeInteger(input.attempt_no) ||
    input.attempt_no < 1 ||
    !input.limits ||
    Object.keys(input.limits).length !== 3
  )
    throw new FetchError("invalid_request");
  for (const [name, maximum] of Object.entries(maxima))
    if (
      !Number.isSafeInteger(input.limits[name]) ||
      input.limits[name] < 1 ||
      input.limits[name] > maximum
    )
      throw new FetchError("invalid_request");
}

export async function extract(input, loaded, signal, proxyOrigin, render) {
  signal.throwIfAborted();
  if (Buffer.byteLength(loaded.body_base64, "base64") > input.limits.html_bytes)
    throw new FetchError("html_too_large");
  const worker = new Worker(new URL("./parse-worker.mjs", import.meta.url), {
    workerData: { loaded, input, proxyOrigin },
    execArgv: [],
    resourceLimits: {
      maxOldGenerationSizeMb: 64,
      maxYoungGenerationSizeMb: 16,
      stackSizeMb: 4,
    },
  });
  let abort;
  try {
    const parsed = await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) {
        abort();
        return;
      }
      let rendered = false;
      worker.on("message", async (message) => {
        if (message.code === "dynamic_shell" && render && !rendered) {
          rendered = true;
          try {
            const result = await render(loaded, input.deadline, signal);
            signal.throwIfAborted();
            if (Buffer.byteLength(result.dom) > input.limits.html_bytes)
              throw new FetchError("html_too_large");
            worker.postMessage({
              body_base64: Buffer.from(result.dom).toString("base64"),
              final_url: result.final_url,
              content_type: "text/html; charset=utf-8",
              rendered: true,
            });
          } catch (error) { reject(error); }
          return;
        }
        if (message.code)
          reject(
            new FetchError(
              Object.hasOwn(statuses, message.code)
                ? message.code
                : "processing_failed",
            ),
          );
        else resolve(message.result);
      });
      worker.once("error", () => reject(new FetchError("processing_failed")));
      worker.once("exit", () => reject(new FetchError("processing_failed")));
    });
    signal.throwIfAborted();
    const result = {
      protocol_version: 1,
      material_id: input.material_id,
      attempt_no: input.attempt_no,
      ...parsed,
      html_sha256: createHash("sha256").update(parsed.html).digest("hex"),
    };
    if (
      Buffer.byteLength(JSON.stringify({ ...result, resources: [] })) >
        input.limits.output_bytes ||
      Buffer.byteLength(JSON.stringify(result)) > 30 * 1024 * 1024
    )
      throw new FetchError("result_too_large");
    return result;
  } finally {
    signal.removeEventListener("abort", abort);
    await worker.terminate();
  }
}
