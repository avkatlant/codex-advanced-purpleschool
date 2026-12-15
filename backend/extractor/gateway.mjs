import http from "node:http";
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

function byteLimit(maximum) {
  let size = 0;
  return new Transform({
    transform(chunk, encoding, done) {
      size += chunk.length;
      done(size > maximum ? new FetchError("html_too_large") : null, chunk);
    },
  });
}

function request(target, address, { signal, ca, port, kind }) {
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
              : "text/html, application/xhtml+xml",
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

export function createGateway({
  resolve = resolveAll,
  allowed = isPublicAddress,
  ca,
  port,
} = {}) {
  return createService("/fetch", async ({ url, kind }, signal) => {
    if (kind !== undefined && kind !== "image")
      throw new FetchError("invalid_request");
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
      });
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        const location = response.headers.location;
        response.destroy();
        if (hop === 5) throw new FetchError("redirect_limit");
        try {
          if (!location) throw new Error();
          target = parseTarget(new URL(location, target).href);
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
      if (
        !(
          kind === "image"
            ? ["image/png", "image/jpeg", "image/gif", "image/webp"]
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
      const streams = [response, byteLimit(MAX_HTML)];
      if (decompress) streams.push(decompress());
      streams.push(
        byteLimit(MAX_HTML),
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
        final_url: target.href,
        content_type: contentType,
        body_base64: bytes.toString("base64"),
      };
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  createGateway().listen(8081, "0.0.0.0");
