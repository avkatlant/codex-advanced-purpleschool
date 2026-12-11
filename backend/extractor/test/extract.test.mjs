import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createLoader } from "../loader.mjs";
import { createGateway } from "../gateway.mjs";
import { source, closeSource, close, listen } from "./fixtures.mjs";

let fixture, gateway, loader, endpoint;
const materialID = "0c2812a6-c041-45d2-8cf0-a0af6149b950";
const limits = {html_bytes:5242880, dom_nodes:20000, output_bytes:1048576};
before(async()=>{
  fixture=await source();
  gateway=createGateway({resolve:async()=>[{address:"127.0.0.1",family:4}],allowed:(address,host)=>address==="127.0.0.1"&&host==="source.test",port:()=>fixture.plain.address().port});
  loader=createLoader(await listen(gateway));
  endpoint=await listen(loader);
});
after(async()=>{await Promise.all([close(loader),close(gateway)]);await closeSource(fixture);});
function input(path="/article") { return {protocol_version:1,material_id:materialID,attempt_no:1,url:"http://source.test"+path,deadline:new Date(Date.now()+12000).toISOString(),limits}; }
async function extract(body, options={}) {
  const res=await fetch(endpoint+"/extract",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),...options});
  return {status:res.status,body:await res.json()};
}
test("versioned extract binds the result to the attempt and fetches exactly once without running resources",async()=>{
  const hits=fixture.hits.get("/article")??0;
  const result=await extract(input());
  assert.equal(result.status,200);
  assert.equal(result.body.protocol_version,1);
  assert.equal(result.body.material_id,materialID);
  assert.equal(result.body.attempt_no,1);
  assert.equal(result.body.final_url,"http://source.test/article");
  assert.equal(result.body.title,"Проверочная статья");
  assert.match(result.body.extractor_version,/readability-0\.6\.0/);
  assert.equal(result.body.quality,"complete");
  assert.equal(result.body.html_sha256,createHash("sha256").update(result.body.html).digest("hex"));
  assert.deepEqual(result.body.diagnostics,[]);
  for(const marker of ["Подзаголовок","ПУНКТ_СТАТЬИ","ЦИТАТА_СТАТЬИ","const sample = 42;"]) assert.ok(result.body.html.includes(marker));
  for(const marker of ["МЕНЮ_САЙТА","РЕКЛАМА_САЙТА","КОММЕНТАРИЙ_САЙТА","SCRIPT_EXECUTED","<script","<iframe","onclick=","style="]) assert.ok(!result.body.html.includes(marker),marker);
  assert.match(result.body.html,/href="http:\/\/source.test\/relative"/);
  assert.match(result.body.html,/rel="noopener noreferrer"/);
  assert.equal(fixture.hits.get("/article"),hits+1);
  assert.equal(fixture.hits.get("/forbidden-resource")??0,0);
});
test("short Russian text succeeds and a missing title uses domain/path",async()=>{
  const short=await extract(input("/short"));
  assert.equal(short.status,200);
  assert.ok(short.body.html.includes("Короткая заметка."));
  const fallback=await extract(input("/no-title"));
  assert.equal(fallback.status,200);
  assert.equal(fallback.body.title,"source.test/no-title");
});
test("empty/non-article pages and unsupported structure never become complete articles",async()=>{
  for(const path of ["/empty","/catalog"]) assert.deepEqual(await extract(input(path)),{status:422,body:{code:"article_not_found"}});
  for(const path of ["/table-24","/table-25","/image"]) assert.deepEqual(await extract(input(path)),{status:422,body:{code:"unsupported_structure"}});
});
test("invalid version, attempt, limits, and expired deadline fail before the source is fetched",async()=>{
  const hits=fixture.hits.get("/article")??0;
  for(const patch of [{protocol_version:2},{material_id:"not-an-id"},{attempt_no:0},{attempt_no:1.5},{limits:{}},{limits:{...limits,dom_nodes:20001}},{limits:{...limits,html_bytes:5242881}},{limits:{...limits,output_bytes:1048577}}]) assert.deepEqual(await extract({...input(),...patch}),{status:400,body:{code:"invalid_request"}});
  assert.deepEqual(await extract({...input(),deadline:new Date(0).toISOString()}),{status:408,body:{code:"deadline_exceeded"}});
  assert.equal(fixture.hits.get("/article")??0,hits);
});
test("caller limits bound HTML, DOM and the complete JSON response",async()=>{
  for(const [path,values,code] of [["/article",{html_bytes:64},"html_too_large"],["/many-nodes",{dom_nodes:100},"dom_too_large"],["/article",{output_bytes:64},"result_too_large"]]) assert.deepEqual(await extract({...input(path),limits:{...limits,...values}}),{status:413,body:{code}});
});
test("deadline cancels extraction and the next request still succeeds; network failure has no retry",async()=>{
  assert.deepEqual(await extract({...input("/many-nodes"),deadline:new Date(Date.now()+100).toISOString()}),{status:408,body:{code:"deadline_exceeded"}});
  assert.equal((await extract(input("/short"))).status,200);
  const hits=fixture.hits.get("/drop")??0;
  assert.deepEqual(await extract(input("/drop?secret=hidden")),{status:502,body:{code:"fetch_failed"}});
  assert.equal(fixture.hits.get("/drop"),hits+1);
  assert.equal((await extract(input("/redirect?to=/short"))).body.final_url,"http://source.test/short");
});
