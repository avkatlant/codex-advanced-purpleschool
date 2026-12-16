import { renderDOM, renderURL } from "./browser.mjs";

const controller = new AbortController();
function cancel() {
  controller.abort(new Error("cancelled"));
  process.stdin.destroy();
}
process.once("SIGINT", cancel);
process.once("SIGTERM", cancel);
process.once("SIGHUP", cancel);
try {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 6 * 1024 * 1024) throw new Error("request_too_large");
    chunks.push(chunk);
  }
  const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("invalid_request");
  if (input.url !== undefined && input.html !== undefined) throw new Error("invalid_request");
  const options = { readySelector: input.ready_selector, deadline: input.deadline, signal: controller.signal };
  const result = input.url !== undefined ? await renderURL(input.url, options) : {dom:await renderDOM(input.html, options)};
  process.stdout.write(JSON.stringify(result) + "\n");
} catch {
  // Upstream HTML, browser logs and filesystem details must not reach the caller.
  process.stderr.write("browser_failed\n");
  process.exitCode = 1;
}
