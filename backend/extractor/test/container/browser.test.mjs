import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access, readFile, readdir } from "node:fs/promises";
import http from "node:http";
import { connect, isIP } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { channel } from "node:diagnostics_channel";
import { chromium } from "playwright-core";
import { renderDOM, renderURL, withBrowserPage } from "../../browser.mjs";

const fixture = "https://fixture.test/article";
const delayed = (text) => `<article></article><script>
setTimeout(() => { document.querySelector('article').textContent = ${JSON.stringify(text)}; }, 400);
</script>`;

async function chromeProcesses() {
  const processes = [];
  for (const pid of (await readdir("/proc")).filter((name) => /^\d+$/.test(name))) {
    try {
      const command = await readFile(`/proc/${pid}/cmdline`, "utf8");
      const status = await readFile(`/proc/${pid}/status`, "utf8");
      if (command.startsWith("/ms-playwright/") || /^Name:\s+(?:chrome|headless_shell)/m.test(status)) {
        processes.push({ pid, command, status });
      }
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ESRCH") throw error;
    }
  }
  return processes;
}

async function assertNoChrome() {
  // init reaps adopted zombies asynchronously after Playwright closes the parent.
  for (let count = 0; count < 40 && (await chromeProcesses()).length; count++) await delay(25);
  assert.deepEqual(await chromeProcesses(), []);
}

test("parallel browser calls queue, overflow, expire and cancel without launching; blocked JS releases the slot", {timeout:45000}, async (t) => {
  const began = Date.now();
  const cgroup = async name => (await readFile(`/sys/fs/cgroup/${name}`, "utf8")).trim();
  const usage = async () => Number((await cgroup("cpu.stat")).match(/^usage_usec (\d+)$/m)[1]);
  const cpuBefore = await usage();
  let peakMemory = 0, peakPids = 0, peakChromiumProcesses = 0;
  let samplingError;
  let sampling = Promise.resolve();
  const sample = async () => {
    peakMemory = Math.max(peakMemory, Number(await cgroup("memory.current")));
    peakPids = Math.max(peakPids, Number(await cgroup("pids.current")));
    peakChromiumProcesses = Math.max(peakChromiumProcesses, (await chromeProcesses()).length);
  };
  const sampler = setInterval(() => {
    sampling = sampling.then(sample).catch(error => { samplingError = error; });
  }, 25);
  const stages = channel("readlater.processing");
  const events = [];
  const record = event => events.push(event);
  stages.subscribe(record);
  const controller = new AbortController();
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  const first = withBrowserPage(async page => {
    await page.setContent("<article>occupied</article>");
    started();
    await page.evaluate(() => { while (true) {} });
  }, {signal:controller.signal, timeout:10000}).catch(error => error);
  const waitFor = async predicate => {
    for (let i = 0; i < 200 && !predicate(); i++) await delay(10);
    assert.ok(predicate(), "expected browser queue state");
  };
  try {
    await Promise.race([ready, first.then(error => { throw error; })]);
    const occupied = (await chromeProcesses()).map(item => item.pid).sort();
    const queued = renderDOM("<article>must not launch</article>", {deadline:new Date(Date.now()+250).toISOString()});
    const expired = assert.rejects(queued, /deadline_exceeded/);
    await waitFor(() => events.some(event => event.contour === "browser" && event.stage === "waiting"));
    const before = Date.now();
    await assert.rejects(renderDOM("<article>overflow</article>"), error => error.code === "busy");
    assert.ok(Date.now()-before < 500, "overflow must fail immediately");
    await expired;
    const queueMilliseconds = Date.now()-before;
    assert.deepEqual((await chromeProcesses()).map(item => item.pid).sort(), occupied);
    const waiter = new AbortController();
    events.length = 0;
    const cancelled = assert.rejects(renderDOM("<article>cancelled</article>", {signal:waiter.signal}), /cancelled/);
    await waitFor(() => events.some(event => event.contour === "browser" && event.stage === "waiting"));
    waiter.abort(new Error("cancelled"));
    await cancelled;
    assert.deepEqual((await chromeProcesses()).map(item => item.pid).sort(), occupied);
    const next = renderDOM(delayed("next succeeds"));
    controller.abort(new Error("active cancelled"));
    assert.match((await first).message, /active cancelled/);
    assert.match(await next, /next succeeds/);
    await assertNoChrome();
    await assert.rejects(renderDOM("<script>while(true){}</script>", {timeout:1500}), /browser_timeout/);
    await assertNoChrome();
    assert.match(await renderDOM("<article>after timeout</article>"), /after timeout/);
    await assertNoChrome();
    assert.equal(Math.max(...events.filter(e => e.contour === "browser").map(e => e.active)), 1);
    clearInterval(sampler);
    await sampling;
    await sample();
    if (samplingError) throw samplingError;
    t.diagnostic(JSON.stringify({fixture:"queue-blocked-js",node:process.version,arch:process.arch,
      elapsed_ms:Date.now()-began,expired_queue_ms:queueMilliseconds,cpu_usec:(await usage())-cpuBefore,peak_memory_bytes:peakMemory,
      peak_pids:peakPids,peak_chromium_processes:peakChromiumProcesses,slots:1,queue:1,cpu_max:await cgroup("cpu.max")}));
    assert.ok(peakMemory > 0 && peakMemory <= 512*1024*1024);
    assert.ok(peakPids > 0 && peakPids <= 128);
    assert.ok(peakChromiumProcesses > 0);
  } finally {
    clearInterval(sampler);
    await sampling;
    controller.abort(new Error("test cleanup"));
    await first;
    stages.unsubscribe(record);
  }
});

async function assertSandbox() {
  const processes = await chromeProcesses();
  const renderer = processes.find(({ command }) => command.includes("--type=renderer"));
  assert.ok(renderer, "a real renderer must exist");
  assert.doesNotMatch(renderer.command, /--no-sandbox|--disable-[^\0 ]*sandbox/, "Chromium sandbox disabled");
  assert.match(renderer.status, /^Uid:\s+1000\s+1000\s+1000\s+1000$/m);
  assert.match(renderer.status, /^NoNewPrivs:\s+1$/m);
  assert.match(renderer.status, /^Seccomp:\s+2$/m);
  // Docker's own filter alone would also report Seccomp=2.
  const filters = Number(renderer.status.match(/^Seccomp_filters:\s+(\d+)$/m)?.[1]);
  const parentFilters = Number((await readFile("/proc/self/status", "utf8")).match(/^Seccomp_filters:\s+(\d+)$/m)?.[1]);
  assert.ok(filters > parentFilters, "renderer must add Chromium's seccomp filter");
  assert.match(renderer.status, /^NSpid:\s+\d+\s+\d+/m, "renderer needs its own PID namespace");
}

test("delayed DOM, real sandbox and a fresh browser for each invocation", async () => {
  assert.equal(process.getuid(), 1000);
  assert.match(await renderDOM(delayed("Первый текст")), /<article>Первый текст<\/article>/);
  await assertNoChrome();
  await withBrowserPage(async (page, context) => {
    assert.equal(context.browser().version(), "159.0.8154.6");
    await context.route(fixture, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: delayed("Второй текст") }));
    await page.goto(fixture);
    await page.locator("article:not(:empty)").waitFor();
    assert.equal(await page.locator("article").textContent(), "Второй текст");
    await assertSandbox();
    await context.addCookies([{ name: "previous", value: "private", url: fixture }]);
    await page.evaluate(() => {
      localStorage.setItem("previous", "private");
      sessionStorage.setItem("previous", "private");
      history.pushState({ private: true }, "", "#previous");
    });
    // Playwright's block replaces register() with a no-op returning undefined.
    assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.register("/sw.js")) === undefined), true);
    assert.deepEqual(context.serviceWorkers(), []);
  });
  await assertNoChrome();
  await withBrowserPage(async (page, context) => {
    assert.deepEqual(await context.cookies(), []);
    await context.route(fixture, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: delayed("Новый текст") }));
    await page.goto(fixture);
    await page.locator("article:not(:empty)").waitFor();
    assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length, history.state]), [0, 0, null]);
    assert.equal(await page.locator("article").textContent(), "Новый текст");
    assert.doesNotMatch(await page.content(), /Первый текст|Второй текст|private/);
  });
  await assertNoChrome();
});

test("the sandbox detector rejects a browser launched with sandbox disabled", async () => {
  const browser = await chromium.launch({ chromiumSandbox: false });
  try {
    await browser.newPage();
    await assert.rejects(assertSandbox, /Chromium sandbox disabled|renderer must add Chromium's seccomp filter|renderer needs its own PID namespace/);
  } finally {
    await browser.close();
  }
  await assertNoChrome();
});

test("OS isolation denies raw TCP and browser requests without Playwright routes", async () => {
  const targets = [
    [process.env.SOURCE_IP, 8080], [process.env.APPLICATION_API_IP, 8080],
    [process.env.APPLICATION_DB_IP, 5432], [process.env.S3_IP, 9000],
    [process.env.EGRESS_IP, 8081], [process.env.EXTRACTOR_IP, 8080],
    ["1.1.1.1", 80], ["169.254.169.254", 80], ["100.100.100.200", 80],
  ];
  for (const [host, port] of targets) {
    assert.ok(isIP(host ?? ""), "concrete, valid addresses are mandatory");
    await assert.rejects(new Promise((resolve, reject) => {
      const socket = connect({ host, port });
      socket.setTimeout(300, () => socket.destroy(new Error("timeout")));
      socket.once("connect", () => { socket.destroy(); resolve(); });
      socket.once("error", reject);
    }), `raw TCP unexpectedly reached ${host}:${port}`);
  }
  await withBrowserPage(async (page) => {
    await page.setContent("<article>Offline</article>");
    for (const [host, port] of targets) {
      const result = await page.evaluate(async (url) => {
        try { await fetch(url, { mode: "no-cors", signal: AbortSignal.timeout(300) }); return true; }
        catch { return false; }
      }, `http://${host}:${port}/browser-denied`);
      assert.equal(result, false, "Chromium unexpectedly reached a forbidden target");
    }
    assert.equal(await page.evaluate(() => new Promise((resolve) => {
      const socket = new WebSocket("ws://1.1.1.1/browser-denied");
      socket.onopen = () => { socket.close(); resolve(true); };
      socket.onerror = () => resolve(false);
      setTimeout(() => { socket.close(); resolve(false); }, 300);
    })), false);
  });
  for (const name of Object.keys(process.env)) {
    assert.doesNotMatch(name, /^(AWS_|S3_(?!IP$)|MINIO_|DATABASE_URL$|PGPASSWORD$)/);
  }
  for (const path of ["/app", "/workspace", "/var/run/docker.sock", "/root/.aws", "/opt/browser/test/container/gateway.mjs"]) {
    await assert.rejects(access(path));
  }
  await assertNoChrome();
});

test("cancellation, timeout and callback failure leave no Chromium processes or profiles", async () => {
  const before = (await readdir("/tmp")).sort();
  const controller = new AbortController();
  await assert.rejects(withBrowserPage(async (page) => {
    await page.setContent("<article>Cancel</article>");
    controller.abort(new Error("cancelled"));
    await page.locator("#never").waitFor();
  }, { signal: controller.signal }), /cancelled/);
  await assertNoChrome();
  await assert.rejects(renderDOM("<article></article>", { readySelector: "#never", timeout: 3000 }));
  await assertNoChrome();
  await assert.rejects(withBrowserPage(() => { throw new Error("fixture failure"); }), /fixture failure/);
  await assertNoChrome();
  await assert.rejects(renderDOM(delayed("Not started"), { signal: AbortSignal.abort(new Error("pre-cancelled")) }), /pre-cancelled/);
  assert.deepEqual((await readdir("/tmp")).sort(), before);
});

test("terminating the stdin driver reaps the browser and removes its private files", async () => {
  const before = (await readdir("/tmp")).sort();
  const child = spawn(process.execPath, ["browser-cli.mjs"], { stdio: ["pipe", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (data) => { output += data; });
  child.stderr.on("data", (data) => { output += data; });
  const exited = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  child.stdin.end(JSON.stringify({ html: "<article>private fixture</article>", ready_selector: "#never" }));
  try {
    for (let count = 0; count < 100 && !(await chromeProcesses()).some(({ command }) => command.includes("--type=renderer")); count++) {
      await delay(50);
    }
    assert.ok((await chromeProcesses()).some(({ command }) => command.includes("--type=renderer")));
  } finally {
    child.kill("SIGTERM");
    const result = await exited;
    assert.equal(result.code, 1);
    assert.equal(result.signal, null);
  }
  assert.equal(output, "browser_failed\n");
  await assertNoChrome();
  assert.deepEqual((await readdir("/tmp")).sort(), before);
});

test("invalid stdin input fails without leaking the request or starting Chromium", async () => {
  const child = spawn(process.execPath, ["browser-cli.mjs"], { stdio: ["pipe", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (data) => { output += data; });
  child.stderr.on("data", (data) => { output += data; });
  const exited = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  child.stdin.end('{"html":"private broken fixture"');
  assert.equal(await exited, 1);
  assert.equal(output, "browser_failed\n");
  await assertNoChrome();
});


test("external scripts and fetch render under the final HTTP(S) origin through the socket gateway", async () => {
  for (const scheme of ["http", "https"]) {
    const result = await renderURL(`http://source.test/redirect?to=${scheme}://source.test/browser/article`, {readySelector:"article:not(:empty)"});
    assert.equal(result.final_url, `${scheme}://source.test/browser/article`);
    assert.match(result.dom, new RegExp(`<article>Текст из данных\\|${scheme}://source.test\\|/browser/article\\|/browser/data</article>`));
    await assertNoChrome();
  }
  await assert.rejects(renderURL("https://wrong.test/browser/article"));
  await assert.rejects(renderURL("http://source.test/loop"));
  await assert.rejects(renderURL("http://source.test/gzip-big"));
  await assert.rejects(renderURL("http://source.test/browser/article", {limits:{requests:1}}));
  await assertNoChrome();
});

test("nested navigation, script, image, fetch, WebSocket and redirected targets obey Q5", async () => {
  const targets = [
    `http://${process.env.SOURCE_IP}/browser-denied`,
    `http://${process.env.APPLICATION_API_IP}:8080/browser-denied`,
    `http://${process.env.APPLICATION_DB_IP}:5432/browser-denied`,
    'http://169.254.169.254/browser-denied', 'http://100.100.100.200/browser-denied',
    'http://mixed.test/browser-denied', 'http://[::1]/browser-denied',
    'http://[::ffff:127.0.0.1]/browser-denied', 'http://[::ffff:8.8.8.8]/browser-denied',
    'http://user:pass@source.test/browser-denied', 'http://source.test:8080/browser-denied',
    'file:///etc/passwd',
    'http://source.test/redirect?to=http://127.0.0.1/browser-denied',
  ];
  const result = await renderURL('http://source.test/browser/denied?targets='+encodeURIComponent(JSON.stringify(targets)), {readySelector:'#done'});
  assert.match(result.dom, /<article id="done">Denied<\/article>/);
  await assertNoChrome();
  const controller = new AbortController();
  const pending = renderURL('http://source.test/slow', {signal:controller.signal});
  setTimeout(()=>controller.abort(new Error('cancelled')), 1500);
  await assert.rejects(pending);
  await assertNoChrome();
});


test("cross-origin CORS and isolated frame requests retain the real origin", async () => {
  const result = await renderURL('https://source.test/browser/cors', {readySelector:'#done'});
  assert.match(result.dom, /<article id="done">alias.test\|alias.test\|https:\/\/source.test\|\|\|cors-denied<\/article>/);
  assert.doesNotMatch(result.dom, /<article[^>]*>[^<]*cors-bypassed/);
  await assertNoChrome();
});

test("socket access without CDP cannot bypass policy or DNS rebinding protection", async () => {
  const call = (path,input={})=>new Promise((resolve,reject)=>{
    const request = http.request({socketPath:'/run/readlater/gateway.sock',path,method:'POST',agent:false,
      headers:{'Content-Type':'application/json'}},response=>{
      let body=''; response.on('data',chunk=>{body+=chunk;});
      response.on('end',()=>{try {resolve({status:response.statusCode,body:JSON.parse(body)});}catch(error){reject(error);}});
      response.on('error',reject);
    });
    request.on('error',reject);
    request.end(JSON.stringify({deadline:new Date(Date.now()+5000).toISOString(),...input}));
  });
  const opened = await call('/session');
  assert.equal(opened.status,200);
  const session = opened.body.session;
  try {
    for (const host of [process.env.SOURCE_IP,process.env.APPLICATION_API_IP,process.env.APPLICATION_DB_IP,'169.254.169.254','100.100.100.200','[::1]','[::ffff:127.0.0.1]','[::ffff:8.8.8.8]','mixed.test']) {
      assert.equal((await call('/fetch',{session,url:`http://${host}/browser-denied`})).status,403);
    }
    for (const [host,port] of [[process.env.APPLICATION_API_IP,8080],[process.env.APPLICATION_DB_IP,5432]]) {
      assert.equal((await call('/fetch',{session,url:`http://${host}:${port}/browser-denied`})).status,400);
    }
    assert.equal((await call('/fetch',{session,url:'http://rebind.test/browser/data'})).status,200);
    assert.equal((await call('/fetch',{session,url:'http://rebind.test/browser-denied'})).status,403);
  } finally { await call('/close',{session}); }
});


test("cross-origin fetch follows CORS-enabled redirects and rejects a redirect without CORS", async () => {
  const result = await renderURL('https://source.test/browser/cors-redirect-page');
  assert.match(result.dom, /<article>https:\/\/alias.test\/browser\/data\|alias.test\|alias.test\|https:\/\/source.test\|\|\|cors-denied<\/article>/);
  await assertNoChrome();
});
