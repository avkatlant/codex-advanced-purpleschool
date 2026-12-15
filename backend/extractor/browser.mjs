import { mkdtemp, rm } from "node:fs/promises";
import { chromium } from "playwright-core";

// Only run inside the network-less extractor-browser container.
export async function withBrowserPage(action, { signal, timeout = 10000 } = {}) {
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 30000) throw new Error("invalid_timeout");
  signal?.throwIfAborted();
  const directory = await mkdtemp("/tmp/readlater-browser-");
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  const timer = setTimeout(() => controller.abort(new Error("browser_timeout")), timeout);
  let launching;
  try {
    const cancelled = new Promise((_, reject) => {
      controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
      if (controller.signal.aborted) reject(controller.signal.reason);
    });
    launching = chromium.launch({
      chromiumSandbox: true,
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
      timeout,
      artifactsDir: directory,
      downloadsPath: directory,
      env: { HOME: directory, TMPDIR: directory, PATH: "/usr/bin:/bin", LANG: "C.UTF-8" },
    });
    return await Promise.race([cancelled, (async () => {
      const browser = await launching;
      controller.signal.throwIfAborted();
      const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
      context.setDefaultTimeout(timeout);
      const page = await context.newPage();
      return action(page, context);
    })()]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    try {
      // Await even an interrupted launch so cancellation cannot orphan its process.
      const browser = await launching?.catch(() => undefined);
      await browser?.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}

export async function renderDOM(html, { readySelector = "article:not(:empty)", ...options } = {}) {
  if (typeof html !== "string" || Buffer.byteLength(html) > 5 * 1024 * 1024) throw new Error("invalid_html");
  if (typeof readySelector !== "string" || !readySelector || readySelector.length > 1024) throw new Error("invalid_selector");
  return withBrowserPage(async (page) => {
    await page.setContent(html, { waitUntil: "domcontentloaded" });
    await page.locator(readySelector).waitFor({ state: "attached" });
    const dom = await page.content();
    if (Buffer.byteLength(dom) > 5 * 1024 * 1024) throw new Error("dom_too_large");
    return dom;
  }, options);
}
