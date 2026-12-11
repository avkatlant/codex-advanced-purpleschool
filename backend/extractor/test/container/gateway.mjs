import { lookup } from "node:dns/promises";
import { createGateway } from "../../gateway.mjs";
import { isPublicAddress, resolveAll } from "../../policy.mjs";

const addresses = await lookup("fetch-source", { all: true });
const cert = await (await fetch("http://fetch-source:8080/cert")).text();
// Exceptions are compiled only into the test image, never enabled by production env.
createGateway({
  resolve: (hostname, signal) => {
    if (hostname === "source.test") return Promise.resolve(addresses);
    if (hostname === "mixed.test") return Promise.resolve([...addresses, {address:"::1", family:6}]);
    return resolveAll(hostname, signal);
  },
  allowed: (address, hostname) => isPublicAddress(address) || (["source.test", "mixed.test"].includes(hostname) && addresses.some((entry) => entry.address === address)),
  ca: cert,
  port: (target) => target.protocol === "https:" ? 8443 : 8080,
}).listen(8081, "0.0.0.0");
