import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access, readFile, readdir } from "node:fs/promises";
import { connect, isIP } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { renderDOM, withBrowserPage } from "../../browser.mjs";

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
    await context.route(fixture, (route) => route.fulfill({ contentType: "text/html", body: delayed("Второй текст") }));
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
    await context.route(fixture, (route) => route.fulfill({ contentType: "text/html", body: delayed("Новый текст") }));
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
