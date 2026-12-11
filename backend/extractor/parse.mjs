import { JSDOM, VirtualConsole } from "jsdom";
import { Readability } from "@mozilla/readability";
import createDOMPurify from "dompurify";
import { FetchError } from "./policy.mjs";

const tags = [
  "div",
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "code",
  "strong",
  "em",
  "b",
  "i",
  "a",
  "br",
  "hr",
  "span",
  "sup",
  "sub",
];

function sanitize(dirty, window) {
  const purify = createDOMPurify(window);
  purify.addHook("afterSanitizeAttributes", (node) => {
    if (node.nodeName !== "A" || !node.hasAttribute("href")) return;
    try {
      const link = new URL(node.getAttribute("href"));
      if (
        !["http:", "https:"].includes(link.protocol) ||
        link.username ||
        link.password
      )
        throw new Error();
      node.setAttribute("href", link.href);
      node.setAttribute("rel", "noopener noreferrer");
    } catch {
      node.removeAttribute("href");
      node.removeAttribute("rel");
    }
  });
  // This is the final serialization boundary; callers must not append untrusted markup.
  return purify.sanitize(dirty, {
    ALLOWED_TAGS: tags,
    ALLOWED_ATTR: ["href", "title", "rel"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    RETURN_DOM: true,
  });
}

export function sanitizeHTML(dirty) {
  const dom = new JSDOM("", { virtualConsole: new VirtualConsole() });
  try {
    return sanitize(dirty, dom.window).innerHTML;
  } finally {
    dom.window.close();
  }
}

export function extractHTML(loaded, limits) {
  const bytes = Buffer.from(loaded.body_base64, "base64");
  if (bytes.length > limits.html_bytes) throw new FetchError("html_too_large");
  // Conservative token preflight bounds hostile DOM allocation before parsing.
  let tokens = 0;
  for (const byte of bytes)
    if (byte === 60 && ++tokens > limits.dom_nodes)
      throw new FetchError("dom_too_large");
  const dom = new JSDOM(bytes, {
    url: loaded.final_url,
    contentType: loaded.content_type,
    virtualConsole: new VirtualConsole(),
  });
  try {
    const document = dom.window.document;
    const walker = document.createTreeWalker(document);
    let nodes = 0;
    while (walker.nextNode())
      if (++nodes > limits.dom_nodes) throw new FetchError("dom_too_large");
    const sourceTitle = (
      document.title ||
      document.querySelector("h1")?.textContent ||
      ""
    ).trim();
    for (const element of document.querySelectorAll(
      'script,style,form,iframe,svg,math,object,embed,nav,aside,#comments,[role="navigation"]',
    ))
      element.remove();
    const candidate = document.querySelector("article, main") ?? document.body;
    const text = candidate.textContent.trim();
    const links = [...candidate.querySelectorAll("a")];
    const linkedText = links.reduce(
      (size, link) => size + link.textContent.trim().length,
      0,
    );
    if (
      !text ||
      (links.length >= 5 && linkedText / Math.max(1, text.length) > 0.6)
    )
      throw new FetchError("article_not_found");
    if (candidate.querySelector("table,img,picture,video,audio"))
      throw new FetchError("unsupported_structure");
    const article = new Readability(document, {
      charThreshold: 0,
      maxElemsToParse: limits.dom_nodes,
    }).parse();
    if (!article?.content) throw new FetchError("article_not_found");
    const clean = sanitize(article.content, dom.window);
    if (!clean.textContent.trim()) throw new FetchError("article_not_found");
    const html = clean.innerHTML;
    if (Buffer.byteLength(html) > limits.output_bytes)
      throw new FetchError("result_too_large");
    const finalURL = new URL(loaded.final_url);
    return {
      extractor_version:
        "html-v1/readability-0.6.0/jsdom-31.0.1/dompurify-3.5.1",
      final_url: finalURL.href,
      content_type: "text/html; charset=utf-8",
      title: (
        sourceTitle ||
        article.title?.trim() ||
        finalURL.host + finalURL.pathname
      ).slice(0, 512),
      html,
      quality: "complete",
      diagnostics: [],
    };
  } finally {
    dom.window.close();
  }
}
