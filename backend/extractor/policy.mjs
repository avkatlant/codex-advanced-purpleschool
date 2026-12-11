import { BlockList, isIP } from "node:net";
import { Resolver } from "node:dns/promises";

export class FetchError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

// Deny special-purpose assignments even when IANA marks an individual exception global.
const blocked = new BlockList();
for (const subnet of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.31.196.0/24",
  "192.52.193.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "192.175.48.0/24",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  "240.0.0.0/4",
]) {
  const [address, prefix] = subnet.split("/");
  blocked.addSubnet(address, Number(prefix), "ipv4");
}
const global6 = new BlockList();
global6.addSubnet("2000::", 3, "ipv6");
for (const [address, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["2620:4f:8000::", 48],
  ["3fff::", 20],
])
  blocked.addSubnet(address, prefix, "ipv6");

export function isPublicAddress(address) {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, "ipv4");
  return (
    family === 6 &&
    global6.check(address, "ipv6") &&
    !blocked.check(address, "ipv6")
  );
}

export function parseTarget(value) {
  try {
    if (typeof value !== "string" || value.length > 8192) throw new Error();
    const authority = /^https?:\/\/([^/\\?#]*)/i.exec(value.trim());
    if (!authority || authority[1].includes("@")) throw new Error();
    const url = new URL(value);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.port
    )
      throw new Error();
    url.hash = "";
    return url;
  } catch {
    throw new FetchError("invalid_url");
  }
}

export async function resolveAll(hostname, signal) {
  if (isIP(hostname)) return [{ address: hostname, family: isIP(hostname) }];
  const resolver = new Resolver({ timeout: 2000, tries: 1 });
  const cancel = () => resolver.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    const results = await Promise.all(
      [4, 6].map(async (family) => {
        try {
          const addresses = await (family === 4
            ? resolver.resolve4(hostname)
            : resolver.resolve6(hostname));
          return addresses.map((address) => ({ address, family }));
        } catch (error) {
          if (["ENODATA", "ENOTFOUND"].includes(error.code)) return [];
          throw error;
        }
      }),
    );
    return results.flat();
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
