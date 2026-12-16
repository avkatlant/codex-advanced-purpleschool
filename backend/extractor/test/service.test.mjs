import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createService } from "../service.mjs";
import { listen, close } from "./fixtures.mjs";

test("a slow response holds admission and cleanup until disconnect, bounding buffered results", async () => {
  let cleaned = 0;
  const server = createService("/result", (input, signal, onFinished) => {
    onFinished(() => { cleaned++; });
    return {body:input.large ? "x".repeat(16*1024*1024) : "ok"};
  }, {maxActive:1});
  const origin = await listen(server);
  const input = {deadline:new Date(Date.now()+5000).toISOString()};
  const request = http.request(origin+"/result", {method:"POST", agent:false});
  const response = new Promise((resolve, reject) => {
    request.once("response", resolve);
    request.once("error", reject);
  });
  request.end(JSON.stringify({...input,large:true}));
  const post = () => fetch(origin+"/result", {method:"POST",body:JSON.stringify(input)});
  try {
    const paused = await response;
    paused.on("error", () => {});
    assert.equal(paused.statusCode, 200);
    assert.equal(cleaned, 0);
    const overflow = await post();
    assert.equal(overflow.status, 429);
    assert.deepEqual(await overflow.json(), {code:"busy"});
    request.destroy();
    for (let i=0; i<100 && cleaned===0; i++) await delay(10);
    assert.equal(cleaned, 1);
    const next = await post();
    assert.equal(next.status, 200);
    assert.deepEqual(await next.json(), {body:"ok"});
  } finally { request.destroy(); await close(server); }
});
