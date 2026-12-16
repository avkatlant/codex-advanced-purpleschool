import { createHook } from 'node:async_hooks';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createLoader } from '../loader.mjs';
import { createGateway } from '../gateway.mjs';
import { source, closeSource, close, listen } from './fixtures.mjs';

const input = path => ({protocol_version:1,material_id:'0c2812a6-c041-45d2-8cf0-a0af6149b950',attempt_no:1,url:'http://source.test'+path,deadline:new Date(Date.now()+10000).toISOString(),limits:{html_bytes:5242880,dom_nodes:20000,output_bytes:1048576}});
test('only successful dynamic shells enter the browser once, then use the existing extraction contract', async () => {
  const fixture = await source();
  const gateway = createGateway({resolve:async()=>[{address:'127.0.0.1',family:4}],allowed:()=>true,port:()=>fixture.plain.address().port});
  let calls = 0;
  const loader = createLoader(await listen(gateway), {render:async (loaded, deadline, signal) => {
    calls++;
    assert.equal(loaded.final_url, 'http://source.test/processing/js-delayed/unit');
    assert.ok(Date.parse(deadline) <= Date.now()+10000);
    signal.throwIfAborted();
    return {dom:'<title>Динамическая статья</title><article><p>Завершённый текст.</p><script>PRIVATE</script></article>',final_url:'http://source.test/final/article'};
  }});
  const endpoint = await listen(loader);
  const post = async path => {
    const response = await fetch(endpoint+'/extract',{method:'POST',body:JSON.stringify(input(path))});
    return {status:response.status,body:await response.json()};
  };
  try {
    for (const [path, status] of [['/article',200],['/short-script',200],['/short-widget',200],['/direct-widget',200],['/direct-body-widget',200],['/double-root-widget',200],['/shell-denied',422],['/login',422],['/challenge',422],['/empty',422],['/json-shell',422],['/empty-script',422],['/nomodule-shell',422],['/fail',502],['/drop',502]]) {
      assert.equal((await post(path)).status,status,path);
      assert.equal(calls,0,path);
      assert.equal(fixture.hits.get(path),1,path);
    }
    assert.equal(fixture.hits.get('/forbidden-resource')??0,0);
    let workers = 0;
    const hook = createHook({init(_id, type) { if (type === 'WORKER') workers++; }});
    hook.enable();
    let result;
    try { result = await post('/processing/js-delayed/unit'); }
    finally { hook.disable(); }
    assert.equal(workers,1,'static and rendered DOM must share one parser worker');
    assert.equal(result.status,200);
    assert.equal(calls,1);
    assert.equal(fixture.hits.get('/processing/js-delayed/unit'),1);
    assert.equal(result.body.final_url,'http://source.test/final/article');
    assert.match(result.body.html,/Завершённый текст/);
    assert.doesNotMatch(result.body.html,/<script|PRIVATE/);
    assert.equal(result.body.html_sha256,createHash('sha256').update(result.body.html).digest('hex'));
    assert.equal(result.body.quality,'complete');
  } finally { await close(loader); await close(gateway); await closeSource(fixture); }
});

test('JavaScript HTTP fixtures return shells and leave DOM execution to the external script',async()=>{
  const fixture=await source();
  const origin=`http://127.0.0.1:${fixture.plain.address().port}`;
  try {
    for(const [kind,html] of [
      ['js-second-app','<div id="root"></div><div id="app"></div><script src="/javascript.js"></script>'],
      ['js-check-status','<main></main><script src="/javascript.js"></script>'],
      ['js-check-statuses','<main></main><script src="/javascript.js"></script>'],
    ]) {
      const path='/processing/'+kind+'/fixture-contract';
      const response=await fetch(origin+path);
      assert.equal(response.status,200);
      assert.equal(await response.text(),html);
      assert.equal(fixture.hits.get(path),1);
    }
    assert.equal(fixture.hits.get('/javascript.js')??0,0);
  } finally {await closeSource(fixture);}
});
