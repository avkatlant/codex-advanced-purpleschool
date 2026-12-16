import { ignoredContent, pendingText, removePendingText } from "./content.mjs";
import { removeAccessPrompts } from "./access.mjs";
import { setTimeout as delay } from "node:timers/promises";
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

export async function renderURL(url, {readySelector = "article:not(:empty)", limits, initialDocument, stabilize = false, timeout = 10000, ...options} = {}) {
  const target = parseTarget(url);
  if (typeof readySelector !== "string" || !readySelector || readySelector.length > 1024) throw new Error("invalid_selector");
  return withBrowserPage(async (page, context, signal, deadline) => {
    const network = await connectBrowserGateway(page, context, {signal,deadline,limits,initialDocument});
    try {
      return await network.wait((async()=>{
        if (stabilize) await page.addInitScript(ignored => {
          let root;
          const outsideSidebar = node => !node.closest(ignored + ',aside,[role="complementary"],form,iframe');
          const pick = selector => [...document.querySelectorAll(selector)].find(outsideSidebar);
          const find = () => pick('article') ?? pick('main') ??
            (root?.isConnected && outsideSidebar(root) ? root : pick('#root,#app,#__next,[aria-busy="true"]'));
          // Prefer article/main as they appear; retain fallback identity across busy-state changes.
          new MutationObserver(records => {
            if (root && !root.isConnected) {
              const replacement = records.find(record => [...record.removedNodes].includes(root));
              root = [...(replacement?.addedNodes ?? [])].find(node => node.nodeType === 1 && outsideSidebar(node));
            }
            root = find() ?? records.find(record =>
              record.attributeName === 'aria-busy' && record.oldValue === 'true' && record.target.isConnected && outsideSidebar(record.target),
            )?.target;
          }).observe(document, {subtree:true, childList:true, attributes:true,
            attributeFilter:['aria-busy'], attributeOldValue:true});
          Object.defineProperty(globalThis, '__readlaterRoot', {value:() => {
            root = find();
            return root;
          }});
        }, ignoredContent);
        await page.goto(target.href, {waitUntil:"domcontentloaded"});
        if (stabilize) {
          let previous = "", since = Date.now();
          for (;;) {
            signal.throwIfAborted();
            // Run the same classifier on a detached copy; source DOM stays untouched.
            const state = await page.evaluate(`(() => {
              const root = globalThis.__readlaterRoot();
              const roots = root?.matches('article,main') ? [root] : [...new Set([
                root, ...document.querySelectorAll('#root,#app,#__next,[aria-busy="true"]'),
              ])].filter(node => node && !node.closest(${JSON.stringify(ignoredContent + ',aside,[role="complementary"],form,iframe')}));
              const originals = [...document.querySelectorAll('*')];
              const documentCopy = document.cloneNode(true);
              const elements = documentCopy.querySelectorAll('*');
              // Resolve corresponding elements before cleanup changes document order.
              const copies = roots.map(node => elements[originals.indexOf(node)]);
              for (const node of documentCopy.querySelectorAll(${JSON.stringify(ignoredContent)})) node.remove();
              const restriction = (${removeAccessPrompts.toString()})(documentCopy);
              (${removePendingText.toString()})(documentCopy.body, ${pendingText});
              const texts = copies.map(copy => {
                for (const heading of copy?.querySelectorAll('h1,h2,h3,h4,h5,h6') ?? []) heading.remove();
                return copy?.getRootNode() === documentCopy ? copy.textContent.trim() : '';
              });
              return {text:texts.find(text => text && !${pendingText}.test(text)) ?? texts[0] ?? '', restriction};
            })()`);
            if (state.restriction) break;
            const {text} = state;
            if (text !== previous) { previous = text; since = Date.now(); }
            // shortcut: a one-second quiet text window, extend only with corpus evidence of slower staged articles.
            if (text && !pendingText.test(text) && Date.now()-since >= 1000) break;
            await delay(100, undefined, {signal});
          }
        } else await page.locator(readySelector).waitFor({state:"attached"});
        network.check();
        slots.stage("extracting");
        const dom = await page.content();
        if (Buffer.byteLength(dom) > 5 * 1024 * 1024) throw new Error("dom_too_large");
        return {dom, final_url:page.url().split("#")[0]};
      })());
    } finally { await network.close(); }
  }, {...options,timeout});
}
