import { lookup } from "node:dns/promises";
import { createGateway, listenBrowserGateway } from "../../gateway.mjs";
import { isPublicAddress, resolveAll } from "../../policy.mjs";

const addresses = await lookup("fetch-source", { all: true });
const cert = await (await fetch("http://fetch-source:8080/cert")).text();
// Exceptions are compiled only into the test image, never enabled by production env.
let rebind = 0;
const options = {
  resolve: (hostname, signal) => {
    if (["source.test", "alias.test"].includes(hostname)) return Promise.resolve(addresses);
    if (hostname === "rebind.test") return Promise.resolve(rebind++ ? [{address:"::1",family:6}] : addresses);
    if (hostname === "mixed.test") return Promise.resolve([...addresses, {address:"::1", family:6}]);
    return resolveAll(hostname, signal);
  },
  allowed: (address, hostname) => isPublicAddress(address) || (["source.test", "alias.test", "mixed.test", "rebind.test"].includes(hostname) && addresses.some((entry) => entry.address === address)),
  ca: cert,
  port: (target) => ["source.test", "alias.test", "mixed.test", "rebind.test"].includes(target.hostname)
    ? target.protocol === "https:" ? 8443 : 8080
    : Number(target.port || (target.protocol === "https:" ? 443 : 80)),
};
createGateway(options).listen(8081, "0.0.0.0");
await listenBrowserGateway(options);
