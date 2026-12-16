import { mkdtemp, rm } from "node:fs/promises";
import { parseTarget } from "./policy.mjs";
import { connectBrowserGateway } from "./browser-network.mjs";
import { chromium } from "playwright-core";
import { createSlots } from "./slots.mjs";

const slots = createSlots("browser");

// Only run inside the network-less extractor-browser container.
export async function withBrowserPage(action, { signal, timeout = 10000, deadline } = {}) {
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 30000) throw new Error("invalid_timeout");
  if (deadline !== undefined && typeof deadline !== "string") throw new Error("invalid_deadline");
  const attemptDeadline = deadline === undefined ? Infinity : Date.parse(deadline);
  if (Number.isNaN(attemptDeadline)) throw new Error("invalid_deadline");
  const expires = Math.min(attemptDeadline, Date.now() + timeout);
  if (expires <= Date.now()) throw new Error("deadline_exceeded");
  signal?.throwIfAborted();
  const controller = new AbortController();
  const timeoutError = () => new Error(attemptDeadline <= expires ? "deadline_exceeded" : "browser_timeout");
  const check = () => {
    if (Date.now() >= expires) controller.abort(timeoutError());
    controller.signal.throwIfAborted();
  };
  const abort = () => controller.abort(signal.reason);
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  const timer = setTimeout(() => controller.abort(timeoutError()), Math.max(1, expires-Date.now()));
  let release;
  let directory;
  let launching;
  let browser;
  let running;
  try {
    release = await slots.acquire(controller.signal);
    check();
    directory = await mkdtemp("/tmp/readlater-browser-");
    check();
    const cancelled = new Promise((_, reject) => {
      controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
      if (controller.signal.aborted) reject(controller.signal.reason);
    });
    slots.stage("loading");
    launching = chromium.launchServer({
      host: "127.0.0.1",
      chromiumSandbox: true,
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
      timeout: Math.max(1, expires-Date.now()),
      artifactsDir: directory,
      downloadsPath: directory,
      env: { HOME: directory, TMPDIR: directory, PATH: "/usr/bin:/bin", LANG: "C.UTF-8" },
    });
    running = (async () => {
      const server = await launching;
      check();
      browser = await chromium.connect(server.wsEndpoint(), {timeout:Math.max(1, expires-Date.now())});
      check();
      const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
      context.setDefaultTimeout(Math.max(1, expires-Date.now()));
      const page = await context.newPage();
      return action(page, context, controller.signal, new Date(expires).toISOString());
    })();
    const result = await Promise.race([cancelled, running]);
    check();
    return result;
  } finally {
    controller.abort(new Error("browser_closed"));
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    try {
      // Await even an interrupted launch so cancellation cannot orphan its process.
      const server = await launching?.catch(() => undefined);
      // Kill the entire process tree even when page JS cannot service a graceful close.
      await server?.kill();
      try { await running?.catch(() => undefined); }
      finally { await browser?.close(); }
    } finally {
      try {
        if (directory) await rm(directory, { recursive: true, force: true });
      } finally { release?.(); }
    }
  }
}

export async function renderDOM(html, { readySelector = "article:not(:empty)", ...options } = {}) {
  if (typeof html !== "string" || Buffer.byteLength(html) > 5 * 1024 * 1024) throw new Error("invalid_html");
  if (typeof readySelector !== "string" || !readySelector || readySelector.length > 1024) throw new Error("invalid_selector");
  return withBrowserPage(async (page) => {
    await page.setContent(html, { waitUntil: "domcontentloaded" });
    await page.locator(readySelector).waitFor({ state: "attached" });
    slots.stage("extracting");
    const dom = await page.content();
    if (Buffer.byteLength(dom) > 5 * 1024 * 1024) throw new Error("dom_too_large");
    return dom;
  }, options);
}

export async function renderURL(url, {readySelector = "article:not(:empty)", limits, timeout = 10000, ...options} = {}) {
  const target = parseTarget(url);
  if (typeof readySelector !== "string" || !readySelector || readySelector.length > 1024) throw new Error("invalid_selector");
  return withBrowserPage(async (page, context, signal, deadline) => {
    const network = await connectBrowserGateway(page, context, {signal,deadline,limits});
    try {
      return await network.wait((async()=>{
        await page.goto(target.href, {waitUntil:"domcontentloaded"});
        await page.locator(readySelector).waitFor({state:"attached"});
        network.check();
        slots.stage("extracting");
        const dom = await page.content();
        if (Buffer.byteLength(dom) > 5 * 1024 * 1024) throw new Error("dom_too_large");
        return {dom, final_url:page.url()};
      })());
    } finally { await network.close(); }
  }, {...options,timeout});
}
