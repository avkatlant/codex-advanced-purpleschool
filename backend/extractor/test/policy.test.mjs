import { test } from "node:test";
import assert from "node:assert/strict";
import { isPublicAddress, parseTarget } from "../policy.mjs";

test("special IPv4 and IPv6 destinations are denied", () => {
  for (const address of ["0.0.0.0", "10.1.1.1", "100.100.100.100", "127.0.0.1", "169.254.169.254", "172.17.0.1", "192.168.1.1", "192.0.0.9", "192.0.2.1", "192.31.196.1", "192.52.193.1", "192.88.99.1", "192.175.48.1", "198.19.1.1", "198.51.100.1", "203.0.113.1", "224.0.0.1", "255.255.255.255", "::", "::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:8.8.8.8", "64:ff9b::a00:1", "100::1", "2001::1", "2001:db8::1", "2002:7f00:1::", "2620:4f:8000::1", "3fff::1", "5f00::1", "fc00::1", "fe80::1", "ff02::1", "not-an-address"]) {
    assert.equal(isPublicAddress(address), false, address);
  }
  for (const address of ["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111", "2001:4860:4860::8888"]) assert.equal(isPublicAddress(address), true, address);
});

test("only credential-free HTTP/HTTPS on standard ports is accepted", () => {
  for (const url of ["relative", "file:///etc/passwd", "ftp://example.com", "http://user:pass@example.com", "https://example.com:8080", "http://example.com:443", "http://example.com:65536"]) assert.throws(() => parseTarget(url), { code: "invalid_url" });
  assert.equal(parseTarget("http://example.com/path?token=secret#section").protocol, "http:");
  assert.equal(parseTarget("https://example.com:443").hostname, "example.com");
  assert.equal(isPublicAddress(parseTarget("http://2130706433").hostname), false);
});
