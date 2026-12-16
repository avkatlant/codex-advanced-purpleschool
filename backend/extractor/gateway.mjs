import http from "node:http";
import { lstat, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import https from "node:https";
import { isIP } from "node:net";
import { checkServerIdentity } from "node:tls";
import { Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createInflate, createBrotliDecompress } from "node:zlib";
import { pathToFileURL } from "node:url";
import {
  FetchError,
  parseTarget,
  isPublicAddress,
  resolveAll,
} from "./policy.mjs";
import { createService, MAX_HTML } from "./service.mjs";

// Reject active formats (including SVG); MIME must match the decoded signature.
function imageType(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")))
    return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "image/jpeg";
  if (["GIF87a", "GIF89a"].includes(bytes.subarray(0, 6).toString()))
    return "image/gif";
  if (
    bytes.subarray(0, 4).toString() === "RIFF" &&
    bytes.subarray(8, 12).toString() === "WEBP"
  )
    return "image/webp";
  return "";
}

function byteLimit(maximum, budget, field) {
  let size = 0;
  return new Transform({
    transform(chunk, encoding, done) {
      size += chunk.length;
      try {
        if (size > maximum) throw new FetchError("html_too_large");
        budget?.consume(field, chunk.length);
        done(null, chunk);
      } catch (error) { done(error); }
    },
  });
}

function request(target, address, { signal, ca, port, kind, origin }) {
  const hostname = target.hostname.replace(/^\[|\]$/g, "");
  return new Promise((resolve, reject) => {
    const transport = target.protocol === "https:" ? https : http;
    const req = transport.request(
      {
        hostname: address.address,
        family: address.family,
        port: port ? port(target) : target.protocol === "https:" ? 443 : 80,
        path: target.pathname + target.search,
        method: "GET",
        agent: false,
        signal,
        headers: {
          Host: target.host,
          Accept:
            kind === "image"
              ? "image/png, image/jpeg, image/gif, image/webp"
              : kind === "browser" ? "*/*" : "text/html, application/xhtml+xml",
          ...(origin ? { Origin: origin } : {}),
          "Accept-Encoding": "gzip, deflate, br",
          Connection: "close",
        },
        maxHeaderSize: 16384,
        ca,
        rejectUnauthorized: true,
        servername: isIP(hostname) ? "" : hostname,
        checkServerIdentity: (_host, cert) =>
          checkServerIdentity(hostname, cert),
      },
      resolve,
    );
    req.once("error", reject);
    req.end();
  });
}

function fetchOperation({resolve = resolveAll, allowed = isPublicAddress, ca, port} = {}) {
  return async ({url, kind, origin}, signal, budget) => {
    let target = parseTarget(url);
    for (let hop = 0; hop <= 5; hop++) {
      const hostname = target.hostname.replace(/^\[|\]$/g, "");
      let addresses;
      try {
        addresses = isIP(hostname)
          ? [{ address: hostname, family: isIP(hostname) }]
          : await resolve(hostname, signal);
      } catch {
        throw new FetchError("dns_failed");
      }
      signal.throwIfAborted();
      if (!addresses.length) throw new FetchError("dns_failed");
      if (
        addresses.some(
          (entry) => !isIP(entry.address) || !allowed(entry.address, hostname),
        )
      )
        throw new FetchError("blocked_address");
      const response = await request(target, addresses[0], {
        signal,
        ca,
        port,
        kind,
        origin,
      });
      const headers = {};
      // Preserve origin/CORS semantics without forwarding cookies, auth or reporting endpoints.
      for (const name of ["access-control-allow-origin", "access-control-expose-headers", "content-security-policy", "x-content-type-options", "x-frame-options"]) {
        if (typeof response.headers[name] === "string") headers[name] = response.headers[name];
      }
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        const location = response.headers.location;
        response.destroy();
        if (hop === 5) throw new FetchError("redirect_limit");
        try {
          if (!location) throw new Error();
          target = parseTarget(new URL(location, target).href);
          if (kind === "browser") return {
            status: response.statusCode,
            headers: {...headers, location: target.href},
            body_base64: "",
          };
        } catch {
          throw new FetchError("invalid_url");
        }
        continue;
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        response.destroy();
        throw new FetchError("upstream_error");
      }
      const contentType = response.headers["content-type"] ?? "";
      headers["content-type"] = contentType;
      if (
        !(
          kind === "image"
            ? ["image/png", "image/jpeg", "image/gif", "image/webp"]
            : kind === "browser"
              ? ["text/html", "application/xhtml+xml", "text/javascript", "application/javascript", "application/json", "text/plain", "text/css", "image/png", "image/jpeg", "image/gif", "image/webp"]
              : ["text/html", "application/xhtml+xml"]
        ).includes(contentType.split(";")[0].trim().toLowerCase())
      ) {
        response.destroy();
        throw new FetchError("unsupported_type");
      }
      const encoding = response.headers["content-encoding"]?.toLowerCase();
      const decoders = {
        gzip: createGunzip,
        deflate: createInflate,
        br: createBrotliDecompress,
      };
      const decompress = Object.hasOwn(decoders, encoding)
        ? decoders[encoding]
        : undefined;
      if (encoding && encoding !== "identity" && !decompress) {
        response.destroy();
        throw new FetchError("unsupported_type");
      }
      const chunks = [];
      const streams = [response, byteLimit(MAX_HTML, budget, "wire_bytes")];
      if (decompress) streams.push(decompress());
      streams.push(
        byteLimit(MAX_HTML, budget, "decoded_bytes"),
        new Writable({
          write(chunk, _encoding, done) {
            chunks.push(chunk);
            done();
          },
        }),
      );
      await pipeline(streams, { signal });
      const bytes = Buffer.concat(chunks);
      if (
        kind === "image" &&
        imageType(bytes) !== contentType.split(";")[0].trim().toLowerCase()
      )
        throw new FetchError("unsupported_type");
      return {
        ...(kind === "browser" ? {status: response.statusCode, headers} : {headers}),
        final_url: target.href,
        content_type: contentType,
        body_base64: bytes.toString("base64"),
      };
    }
  };
}

export function createGateway(options) {
  const fetch = fetchOperation(options);
  return createService("/fetch", (input, signal) => {
    if (input.kind !== undefined && input.kind !== "image") throw new FetchError("invalid_request");
    return fetch({...input, origin:undefined}, signal);
  });
}

export function createBrowserGateway(options) {
  const fetch = fetchOperation(options);
  const sessions = new Map();
  const maximum = {requests: 100, wire_bytes: 20 * 1024 * 1024, decoded_bytes: 20 * 1024 * 1024};
  const close = (id) => {
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    clearTimeout(session.timer);
    session.controller.abort(new FetchError("deadline_exceeded"));
  };
  const server = createService({
    "/session": ({deadline, limits = {}}) => {
      if (!limits || typeof limits !== "object" || Array.isArray(limits) || Object.keys(limits).some(key=>!Object.hasOwn(maximum,key))) throw new FetchError("invalid_request");
      const remaining = {...maximum, ...limits};
      for (const key of Object.keys(maximum)) {
        if (!Number.isSafeInteger(remaining[key]) || remaining[key] < 1 || remaining[key] > maximum[key]) throw new FetchError("invalid_request");
      }
      if (sessions.size >= 2) throw new FetchError("busy");
      const id = randomUUID();
      const controller = new AbortController();
      const expires = Math.min(Date.parse(deadline), Date.now() + 30000);
      const timer = setTimeout(()=>close(id), Math.max(1,expires-Date.now()));
      timer.unref();
      sessions.set(id, {controller, timer, consume(key, bytes) {
        remaining[key] -= bytes;
        if (remaining[key] < 0) {
          const error = new FetchError("browser_limit");
          controller.abort(error);
          throw error;
        }
      }});
      return {session: id};
    },
    "/fetch": async (input, signal) => {
      const session = sessions.get(input.session);
      if (!session) throw new FetchError("invalid_request");
      session.consume("requests", 1);
      if (input.origin !== undefined && input.origin !== "null") {
        const origin = parseTarget(input.origin);
        if (origin.origin !== input.origin) throw new FetchError("invalid_request");
      }
      const combined = AbortSignal.any([signal, session.controller.signal]);
      try {
        combined.throwIfAborted();
        return await fetch({...input, kind:"browser"}, combined, session);
      } catch (error) {
        if (session.controller.signal.aborted) throw session.controller.signal.reason;
        throw error;
      }
    },
    "/close": ({session}) => { close(session); return {}; },
  });
  server.once("close", ()=>{ for (const id of sessions.keys()) close(id); });
  return server;
}

export async function listenBrowserGateway(options) {
  const path = "/run/readlater/gateway.sock";
  try {
    if (!(await lstat(path)).isSocket()) throw new Error("invalid_socket");
    await unlink(path);
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  const server = createBrowserGateway(options);
  server.listen(path);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createGateway().listen(8081, "0.0.0.0");
  await listenBrowserGateway();
}
