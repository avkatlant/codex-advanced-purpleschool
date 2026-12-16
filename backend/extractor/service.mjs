import http from "node:http";
import { finished } from "node:stream/promises";
import { FetchError } from "./policy.mjs";

export const MAX_HTML = 5 * 1024 * 1024;
export const statuses = {
  invalid_url: 400,
  invalid_request: 400,
  blocked_address: 403,
  deadline_exceeded: 408,
  html_too_large: 413,
  busy: 429,
  browser_limit: 413,
  fetch_failed: 502,
  dns_failed: 502,
  upstream_error: 502,
  redirect_limit: 502,
  unsupported_type: 502,
  article_not_found: 422,
  access_restricted: 422,
  challenge: 422,
  unsupported_structure: 422,
  dom_too_large: 413,
  result_too_large: 413,
  processing_failed: 502,
};

export async function readBytes(stream, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) throw new FetchError("html_too_large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export function createService(path, operation, {maxActive = 2, bodyLimit = 16384} = {}) {
  const routes = typeof path === "string" ? { [path]: operation } : path;
  let active = 0;
  const server = http.createServer(
    { maxHeaderSize: 8192 },
    async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", "application/json");
      if (req.method === "GET" && req.url === "/healthz") {
        res.end("{}");
        return;
      }
      if (req.method !== "POST" || !Object.hasOwn(routes, req.url)) {
        res.writeHead(404).end("{}");
        return;
      }
      if (active >= maxActive) {
        res.writeHead(429).end('{"code":"busy"}');
        return;
      }
      active++;
      const disconnected = new AbortController();
      const disconnect = () => {
        if (!res.writableFinished) disconnected.abort();
      };
      res.on("close", disconnect);
      const bodyTimer = setTimeout(() => req.destroy(), 5000);
      let signal;
      let complete;
      try {
        let input;
        try {
          input = JSON.parse((await readBytes(req, bodyLimit)).toString());
        } catch {
          throw new FetchError("invalid_request");
        }
        clearTimeout(bodyTimer);
        const deadline =
          typeof input?.deadline === "string"
            ? Date.parse(input.deadline)
            : NaN;
        if (!Number.isFinite(deadline)) throw new FetchError("invalid_request");
        if (deadline <= Date.now()) throw new FetchError("deadline_exceeded");
        const expires = Math.min(deadline, Date.now() + 180000);
        const duration = expires - Date.now();
        signal = AbortSignal.any([
          disconnected.signal,
          AbortSignal.timeout(Math.max(1, duration)),
        ]);
        const result = await routes[req.url](
          { ...input, deadline: new Date(expires).toISOString() },
          signal,
          cleanup => { complete = cleanup; },
        );
        signal.throwIfAborted();
        const abortResponse = () => res.destroy();
        signal.addEventListener("abort", abortResponse, {once:true});
        try {
          const sent = finished(res, {cleanup:true});
          res.end(JSON.stringify(result));
          await sent;
        } finally { signal.removeEventListener("abort", abortResponse); }
      } catch (error) {
        const code = signal?.aborted
          ? "deadline_exceeded"
          : error instanceof FetchError && statuses[error.code]
            ? error.code
            : "fetch_failed";
        if (!res.headersSent && !res.destroyed)
          res.writeHead(statuses[code]).end(JSON.stringify({ code }));
      } finally {
        clearTimeout(bodyTimer);
        active--;
        complete?.();
        res.removeListener("close", disconnect);
      }
    },
  );
  server.headersTimeout = 5000;
  server.requestTimeout = 10000;
  server.maxConnections = 8;
  return server;
}
