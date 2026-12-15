import { test } from "node:test";
import assert from "node:assert/strict";

function input(path) {return {protocol_version:1,material_id:"0c2812a6-c041-45d2-8cf0-a0af6149b950",attempt_no:1,url:"http://source.test"+path,deadline:new Date(Date.now()+15000).toISOString(),limits:{html_bytes:5242880,dom_nodes:20000,output_bytes:1048576}};}
async function extract(body) {const res=await fetch('http://127.0.0.1:8080/extract',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});return {status:res.status,body:await res.json()};}
async function stats() {const response=await fetch('http://127.0.0.1:8080/load',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:'http://source.test/stats',deadline:new Date(Date.now()+3000).toISOString()})});const result=await response.json();return JSON.parse(Buffer.from(result.body_base64,'base64').toString());}
test("actual isolated extract service returns clean Russian article with no resource fetches",async()=>{
  const before=await stats();
  const result=await extract(input('/article'));
  assert.equal(result.status,200);
  assert.equal(result.body.title,'Проверочная статья');
  assert.ok(result.body.html.includes('Подзаголовок'));
  assert.doesNotMatch(result.body.html,/<script|<iframe|style=|onclick=|МЕНЮ_САЙТА|SCRIPT_EXECUTED/);
  const after=await stats();
  assert.equal(after['/article'],(before['/article']??0)+1);
  assert.equal(after['/forbidden-resource']??0,before['/forbidden-resource']??0);
});
test("real service rejects empty, expired, structure-loss and over-budget extraction",async()=>{
  assert.deepEqual(await extract(input('/empty')),{status:422,body:{code:'article_not_found'}});
  const table = await extract(input("/table-25"));
  assert.equal(table.status,200);
  assert.equal(table.body.quality,"complete");
  assert.match(table.body.html,/<thead>/);
  assert.deepEqual(await extract({...input('/short'),deadline:new Date(0).toISOString()}),{status:408,body:{code:'deadline_exceeded'}});
  assert.deepEqual(await extract({...input('/many-nodes'),limits:{...input('').limits,dom_nodes:100}}),{status:413,body:{code:'dom_too_large'}});
  assert.deepEqual(await extract({...input('/many-nodes'),deadline:new Date(Date.now()+100).toISOString()}),{status:408,body:{code:'deadline_exceeded'}});
  assert.equal((await extract(input('/short'))).status,200);
});
