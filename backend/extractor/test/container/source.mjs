import { source, close, closeSource } from "../fixtures.mjs";
const fixture = await source();
await Promise.all([close(fixture.plain), close(fixture.secure)]);
fixture.plain.listen(8080, "0.0.0.0");
fixture.secure.listen(8443, "0.0.0.0");
process.on("SIGTERM", async () => { await closeSource(fixture); process.exit(0); });
