import { source, close, closeSource } from "../fixtures.mjs";
import http from "node:http";
import { articles } from "../articles.mjs";
const fixture = await source();
await Promise.all([close(fixture.plain), close(fixture.secure)]);
fixture.plain.listen(8080, "0.0.0.0");
fixture.secure.listen(8443, "0.0.0.0");
// Test-only control listener survives stopping both actual source listeners.
const admin=http.createServer(async(req,res)=>{
  const url=new URL(req.url,"http://fixture");
  if(req.method==="GET"&&url.pathname==="/stats") {res.end(JSON.stringify(Object.fromEntries(fixture.hits)));return;}
  if(req.method==="POST"&&url.pathname==="/recover") {fixture.recovered.add(url.searchParams.get("path"));res.end("recovered");return;}
  if(req.method==="POST"&&url.pathname==="/release") {
    const held=fixture.waiting.get(url.searchParams.get("path"));
    if(!held){res.writeHead(404).end();return;}
    const article=url.searchParams.get("article") ?? "/article";
    if(!Object.hasOwn(articles,article)){res.writeHead(400).end();return;}
    if(url.searchParams.get("drop")==="1") held.destroy();
    else held.end(articles[article]);
    res.end("released");return;
  }
  if(req.method==="POST"&&url.pathname==="/start") {
    await Promise.all([[fixture.plain,8080],[fixture.secure,8443]].map(([server,port])=>server.listening ? Promise.resolve() : new Promise(resolve=>server.listen(port,"0.0.0.0",resolve))));
    res.end("started");return;
  }
  if(req.method==="POST"&&url.pathname==="/stop") {await Promise.all([close(fixture.plain),close(fixture.secure)]);res.end("stopped");return;}
  res.writeHead(404).end();
}).listen(8082,"0.0.0.0");
process.on("SIGTERM", async () => { await close(admin); await closeSource(fixture); process.exit(0); });
