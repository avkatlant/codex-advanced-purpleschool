import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { createGateway } from "../gateway.mjs";
import { createLoader } from "../loader.mjs";
import { isPublicAddress } from "../policy.mjs";
import { source, closeSource, close, listen, MAX_HTML } from "./fixtures.mjs";

let fixture, gateway, loader, endpoint;
let lookups = 0;
before(async () => {
  fixture = await source();
  gateway = createGateway({
    resolve: async (hostname) => {
      lookups++;
      if (hostname === "broken.test") throw new Error("dns secret query=hidden");
      return hostname === "mixed.test" ? [{address:"127.0.0.1",family:4},{address:"::1",family:6}] : [{address:"127.0.0.1",family:4}];
    },
    allowed: (address, hostname) => isPublicAddress(address) || (address === "127.0.0.1" && ["source.test", "wrong.test", "mixed.test"].includes(hostname)),
    ca: fixture.cert,
    // Test-only port routing; public API callers cannot override the connection.
    port: (target) => target.protocol === "https:" ? fixture.secure.address().port : fixture.plain.address().port,
  });
  const origin = await listen(gateway);
  loader = createLoader(origin);
  endpoint = await listen(loader);
});
after(async () => {
  await Promise.all([close(loader), close(gateway)]);
  await closeSource(fixture);
});

async function load(url, milliseconds = 4000) {
  const response = await fetch(endpoint + "/load", {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({url,deadline:new Date(Date.now()+milliseconds).toISOString()})});
  return { status:response.status, body:await response.json() };
}

test("HTTP and HTTPS use the validated IP, preserving Host, SNI and original scheme", async () => {
  for (const protocol of ["http", "https"]) {
    const beforeLookups = lookups;
    const result = await load(`${protocol}://source.test/ok?token=private#section`);
    assert.equal(result.status, 200);
    assert.equal(result.body.final_url, `${protocol}://source.test/ok?token=private`);
    const html = Buffer.from(result.body.body_base64,"base64").toString();
    assert.equal(html, `<p>Статья|source.test|${protocol === "https" ? "source.test" : ""}</p>`);
    assert.equal(lookups - beforeLookups, 1, "no second DNS lookup during connect");
  }
  assert.equal((await load("https://wrong.test/ok")).status, 502, "TLS hostname validation stays enabled");
});

test("unsafe targets, mixed DNS answers and redirects never reach the source", async () => {
  const beforeHits = fixture.hits.get("/blocked") ?? 0;
  for (const url of ["http://127.0.0.1/blocked?secret=hidden", "http://[::1]/blocked", "http://[::ffff:127.0.0.1]/blocked", "http://mixed.test/blocked", "http://source.test/redirect?to="+encodeURIComponent("http://127.0.0.1/blocked?secret=hidden")]) {
    const result = await load(url);
    assert.equal(result.status, 403);
    assert.deepEqual(result.body,{code:"blocked_address"});
  }
  assert.equal(fixture.hits.get("/blocked") ?? 0, beforeHits);
  assert.equal((await load("http://source.test/redirect?to=/ok")).status,200);
  assert.equal((await load("http://source.test/loop")).body.code,"redirect_limit");
});

test("limits count real decoded bytes, including gzip and absent Content-Length", async () => {
  for (const path of ["/limit", "/gzip-limit"]) {
    const result=await load("http://source.test"+path);
    assert.equal(result.status,200);
    assert.equal(Buffer.from(result.body.body_base64,"base64").length,MAX_HTML);
  }
  for (const path of ["/big", "/gzip-big"]) assert.deepEqual(await load("http://source.test"+path),{status:413,body:{code:"html_too_large"}});
  assert.equal((await load("http://source.test/lying-length",200)).status,502);
});

test("deadline cancels a stalled response without retry; failures reveal no source body or URL", async () => {
  const beforeHits=fixture.hits.get("/slow") ?? 0;
  const started=Date.now();
  assert.deepEqual(await load("http://source.test/slow?token=secret",150),{status:408,body:{code:"deadline_exceeded"}});
  assert.ok(Date.now()-started<1500);
  assert.equal(fixture.hits.get("/slow"),beforeHits+1);
  const dropped=fixture.hits.get("/drop") ?? 0;
  assert.deepEqual(await load("http://source.test/drop?secret=hidden"),{status:502,body:{code:"fetch_failed"}});
  assert.equal(fixture.hits.get("/drop"),dropped+1);
  assert.deepEqual(await load("http://source.test/fail"),{status:502,body:{code:"upstream_error"}});
  assert.deepEqual(await load("http://broken.test/?secret=hidden"),{status:502,body:{code:"dns_failed"}});
  assert.equal((await load("http://source.test/ok",-1)).body.code,"deadline_exceeded");
});

test("image bytes, MIME and decompression use the same validated egress with exact size bounds",async()=>{
  const image=async(path)=>{
    const response=await fetch(endpoint+'/load',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:'http://source.test'+path,kind:'image',deadline:new Date(Date.now()+8000).toISOString()})});
    return {status:response.status,body:await response.json()};
  };
  for(const path of ['/images/ok.png','/images/gzip.png']) {
    const result=await image(path+'?size='+MAX_HTML);
    assert.equal(result.status,200);
    assert.equal(Buffer.from(result.body.body_base64,'base64').length,MAX_HTML);
    assert.equal((await image(path+'?size='+(MAX_HTML+1))).status,413);
  }
  for(const path of ['/images/wrong.png','/images/fake.png']) assert.equal((await image(path)).status,502);
  assert.equal((await image('/images/redirect?to=http://127.0.0.1/blocked')).status,403);
  assert.equal((await image('/images/redirect?to=/images/ok.png')).status,200);
});
