import { test } from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import { access } from "node:fs/promises";

async function load(url) {
  const response = await fetch("http://127.0.0.1:8080/load", {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({url,deadline:new Date(Date.now()+3000).toISOString()})});
  return { status:response.status, body:await response.json() };
}
async function stats() {
  const result=await load("http://source.test/stats");
  assert.equal(result.status,200);
  return JSON.parse(Buffer.from(result.body.body_base64,"base64").toString());
}
function directConnection(host, port) {
  return new Promise((resolve,reject) => {
    const socket=connect({host,port});
    socket.setTimeout(500,()=>socket.destroy(new Error("timeout")));
    socket.once("connect",()=>{socket.destroy();resolve();});
    socket.once("error",reject);
  });
}

test("the actual loader container has no direct public, source, application or metadata route", async () => {
  for (const [host,port] of [["1.1.1.1",80],[process.env.SOURCE_IP,8080],[process.env.APPLICATION_API_IP,8080],[process.env.APPLICATION_DB_IP,5432],["169.254.169.254",80]]) {
    assert.ok(host,"test must receive concrete container IPs");
    await assert.rejects(directConnection(host,port),"direct egress unexpectedly connected");
  }
  assert.equal(process.getuid(),1000);
  assert.equal(process.env.DATABASE_URL,undefined);
  assert.equal(process.env.PGPASSWORD,undefined);
  await assert.rejects(access("/app/backend/api"));
  await assert.rejects(access("/var/run/docker.sock"));
});

test("HTTP and HTTPS fixtures load through the only permitted egress path", async () => {
  for (const scheme of ["http","https"]) {
    const result=await load(`${scheme}://source.test/ok`);
    assert.equal(result.status,200);
    assert.ok(Buffer.from(result.body.body_base64,"base64").toString().includes("Статья|source.test"));
  }
});

test("bypassing the loader cannot bypass gateway policy; denied connections never hit the source", async () => {
  const before=await stats();
  for (const target of [`http://${process.env.SOURCE_IP}/blocked`,"http://127.0.0.1/blocked","http://[::1]/blocked","http://[::ffff:127.0.0.1]/blocked","http://mixed.test/blocked",`http://source.test/redirect?to=${encodeURIComponent(`http://${process.env.SOURCE_IP}/blocked`)}`]) {
    assert.deepEqual(await load(target),{status:403,body:{code:"blocked_address"}});
  }
  const bypass=await fetch("http://fetch-egress:8081/fetch",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({url:`http://${process.env.SOURCE_IP}/blocked?secret=hidden`,deadline:new Date(Date.now()+3000).toISOString()})});
  assert.equal(bypass.status,403);
  assert.deepEqual(await bypass.json(),{code:"blocked_address"});
  assert.equal((await stats())["/blocked"] ?? 0,before["/blocked"] ?? 0);
});

test("real container deadlines and gzip limits are enforced without another fetch", async () => {
  const result=await load("http://source.test/gzip-big");
  assert.deepEqual(result,{status:413,body:{code:"html_too_large"}});
  const before=await stats();
  assert.deepEqual(await load("http://source.test/drop?secret=hidden"),{status:502,body:{code:"fetch_failed"}});
  assert.equal((await stats())["/drop"],(before["/drop"] ?? 0)+1);
});
