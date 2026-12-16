import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { createBrowserGateway } from "../gateway.mjs";
import { source, closeSource, close, listen, MAX_HTML } from "./fixtures.mjs";

let fixture, server, endpoint;
let rebinding = 0;
before(async () => {
  fixture = await source();
  server = createBrowserGateway({
    resolve: async (host) => {
      if (host === 'rebind.test' && rebinding++) return [{address:'::1',family:6}];
      if (host === 'mixed.test') return [{address:'127.0.0.1',family:4},{address:'::1',family:6}];
      return [{address:'127.0.0.1',family:4}];
    },
    allowed: (address, host) => address === '127.0.0.1' && ['source.test','wrong.test','rebind.test','mixed.test'].includes(host),
    ca: fixture.cert,
    port: target => target.protocol === 'https:' ? fixture.secure.address().port : fixture.plain.address().port,
  });
  endpoint = await listen(server);
});
after(async () => { await close(server); await closeSource(fixture); });
async function call(path, input = {}) {
  const response = await fetch(endpoint + path, {method:'POST', headers:{'Content-Type':'application/json'},body:JSON.stringify({deadline:new Date(Date.now()+5000).toISOString(),...input})});
  return {status:response.status, body:await response.json()};
}
async function session(limits) { const result = await call('/session', {limits}); assert.equal(result.status,200); return result.body.session; }
async function get(id, url, extra = {}) { return call('/fetch', {session:id,url,...extra}); }

test('browser scripts/data use pinned HTTP(S), safe CORS and no upstream credentials',async()=>{
  const id = await session();
  for (const scheme of ['http','https']) {
    const result = await get(id, `${scheme}://source.test/browser/data`, {origin:'https://source.test',headers:{Cookie:'secret',Authorization:'secret'}});
    assert.equal(result.status,200);
    assert.equal(result.body.status,200);
    assert.equal(result.body.headers['access-control-allow-origin'],'https://source.test');
    assert.equal(result.body.headers['set-cookie'],undefined);
    const data = JSON.parse(Buffer.from(result.body.body_base64,'base64'));
    assert.deepEqual(data,{text:'Текст из данных',host:'source.test',sni:scheme==='https'?'source.test':'',origin:'https://source.test',cookie:'',authorization:''});
  }
  assert.equal((await get(id,'https://wrong.test/browser/data')).status,502);
  assert.equal((await get(id,'http://source.test/browser/script.js')).body.headers['content-type'],'application/javascript');
  const redirect = await get(id,'http://source.test/redirect?to=https://source.test/browser/article');
  assert.equal(redirect.body.status,302);
  assert.equal(redirect.body.headers.location,'https://source.test/browser/article');
  assert.equal((await get(id,'http://source.test/redirect?to=file:///etc/passwd')).status,400);
  await call('/close',{session:id});
});

test('direct socket callers cannot bypass URL, all DNS answers or rebinding checks',async()=>{
  const id = await session();
  const before = fixture.hits.get('/blocked') ?? 0;
  for(const url of ['file:///etc/passwd','ws://source.test/blocked','http://user:pass@source.test/blocked','http://source.test:8080/blocked','http://127.0.0.1/blocked','http://[::1]/blocked','http://[::ffff:127.0.0.1]/blocked','http://[::ffff:8.8.8.8]/blocked','http://mixed.test/blocked']) {
    assert.ok([400,403].includes((await get(id,url)).status),url);
  }
  assert.equal((await get(id,'http://rebind.test/ok')).status,200);
  assert.equal((await get(id,'http://rebind.test/blocked')).status,403);
  assert.equal(fixture.hits.get('/blocked') ?? 0,before);
  await call('/close',{session:id});
});

test('session limits count requests and actual wire/decoded bytes across responses',async()=>{
  let id = await session({requests:1,wire_bytes:MAX_HTML,decoded_bytes:MAX_HTML});
  assert.equal((await get(id,'http://source.test/ok')).status,200);
  assert.equal((await get(id,'http://source.test/ok')).body.code,'browser_limit');
  await call('/close',{session:id});
  for (const [path,limits] of [
    ['/limit',{requests:4,wire_bytes:MAX_HTML,decoded_bytes:MAX_HTML}],
    ['/gzip-limit',{requests:4,wire_bytes:MAX_HTML,decoded_bytes:MAX_HTML}],
  ]) {
    id = await session(limits);
    assert.equal((await get(id,'http://source.test'+path)).status,200);
    assert.equal((await get(id,'http://source.test/ok')).body.code,'browser_limit');
    await call('/close',{session:id});
  }
  id = await session();
  assert.equal((await get(id,'http://source.test/gzip-big')).status,413);
  const before = fixture.hits.get('/drop') ?? 0;
  assert.equal((await get(id,'http://source.test/drop?secret=hidden')).body.code,'fetch_failed');
  assert.equal(fixture.hits.get('/drop'),before+1);
  await call('/close',{session:id});
});

test('closing a session cancels its streams; expired/unknown sessions cannot fetch',{timeout:10000},async()=>{
  const id = await session();
  const loading = get(id,'http://source.test/slow');
  // Wait for the source to have opened its response, not an arbitrary sleep.
  for(let count=0;count<200 && !(fixture.hits.get('/slow') ?? 0);count++) await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(fixture.hits.get('/slow'),1);
  assert.equal((await call('/close',{session:id})).status,200);
  assert.equal((await loading).status,408);
  assert.equal((await get(id,'http://source.test/ok')).status,400);
  assert.equal((await call('/session',{deadline:new Date(0).toISOString()})).status,408);
  assert.equal((await call('/session',{limits:{requests:101}})).status,400);
});


test('redirect responses retain the same CORS allowlist without cookies or invented permissions',async()=>{
  const id = await session();
  try {
    for (const allow of [1,0]) {
      const result = await get(id,`https://source.test/browser/cors-redirect?allow=${allow}`,{origin:'https://source.test'});
      assert.equal(result.status,200);
      assert.equal(result.body.status,302);
      assert.equal(result.body.headers.location,'https://source.test/browser/data');
      assert.equal(result.body.headers['access-control-allow-origin'],allow ? 'https://source.test' : undefined);
      assert.equal(result.body.headers['access-control-expose-headers'],allow ? 'X-Article' : undefined);
      assert.equal(result.body.headers['set-cookie'],undefined);
    }
  } finally { await call('/close',{session:id}); }
});
