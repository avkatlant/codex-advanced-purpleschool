import { ignoredContent, pendingText, removePendingText } from "./content.mjs";
import { removeAccessPrompts } from "./access.mjs";
import { JSDOM, VirtualConsole } from "jsdom";
import { Readability } from "@mozilla/readability";
import createDOMPurify from "dompurify";
import { FetchError } from "./policy.mjs";

const tags = [
  "div",
  "img",
  "figure",
  "figcaption",
  "table",
  "caption",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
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

function sanitize(dirty, window, imageURLs = new Set()) {
  const purify = createDOMPurify(window);
  purify.addHook("afterSanitizeAttributes", (node) => {
    if (node.nodeName === "IMG") {
      if (!imageURLs.has(node.getAttribute("src"))) {
        node.remove();
        return;
      }
    } else {
      node.removeAttribute("src");
      node.removeAttribute("alt");
    }
    for (const attr of ["colspan", "rowspan"]) {
      if (
        node.hasAttribute(attr) &&
        (!/^[1-9]\d{0,2}$/.test(node.getAttribute(attr)) ||
          !["TD", "TH"].includes(node.nodeName))
      )
        node.removeAttribute(attr);
    }
    if (
      node.hasAttribute("scope") &&
      (node.nodeName !== "TH" ||
        !["row", "col", "rowgroup", "colgroup"].includes(
          node.getAttribute("scope"),
        ))
    )
      node.removeAttribute("scope");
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
  const clean = purify.sanitize(dirty, {
    ALLOWED_TAGS: tags,
    ALLOWED_ATTR: [
      "src",
      "alt",
      "href",
      "title",
      "rel",
      "colspan",
      "rowspan",
      "scope",
    ],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    RETURN_DOM: true,
  });
  // Trusted reader controls are added only after removing all source attributes.
  // They are serialized before checksum calculation; the worker never rewrites HTML.
  for (const table of clean.querySelectorAll("table")) {
    const region = window.document.createElement("div");
    region.setAttribute("role", "region");
    region.setAttribute(
      "aria-label",
      "Таблица: " +
        (table.querySelector("caption")?.textContent.trim() || "данные статьи"),
    );
    region.setAttribute("tabindex", "0");
    table.replaceWith(region);
    region.append(table);
  }
  return clean;
}

export function sanitizeHTML(dirty, imageURLs) {
  const dom = new JSDOM("", { virtualConsole: new VirtualConsole() });
  try {
    return sanitize(dirty, dom.window, imageURLs).innerHTML;
  } finally {
    dom.window.close();
  }
}

function hasProse(element) {
  return [...element.querySelectorAll("p,pre,td")].some((node) =>
    node.textContent.trim() && !pendingText.test(node.textContent.trim()),
  );
}

export function extractHTML(loaded, limits, materialID, attemptNo) {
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
    // Resolve links before Readability mutates the DOM. An invalid base is ignored.
    let baseURL = loaded.final_url;
    try {
      const base = document.querySelector("base[href]");
      const parsed = new URL(
        base?.getAttribute("href") ?? loaded.final_url,
        loaded.final_url,
      );
      if (
        ["http:", "https:"].includes(parsed.protocol) &&
        !parsed.username &&
        !parsed.password
      )
        baseURL = parsed.href;
    } catch {
      /* use the final response URL */
    }
    for (const link of document.querySelectorAll("a[href]")) {
      try {
        link.setAttribute(
          "href",
          new URL(link.getAttribute("href"), baseURL).href,
        );
      } catch {
        link.removeAttribute("href");
      }
    }
    const scripted = !loaded.rendered && [...document.scripts].some((script) => {
      const type = script.type.trim().toLowerCase();
      if (type !== "module" && (script.hasAttribute("nomodule") ||
          !["", "text/javascript", "application/javascript"].includes(type))) return false;
      return !!(script.getAttribute("src") ?? script.textContent).trim();
    });
    // jsdom can move a leading noscript paragraph into body, even on the Chromium snapshot.
    if ((scripted || loaded.rendered) && document.head?.querySelector("noscript")) {
      const notice = document.body?.firstElementChild;
      if (notice?.matches("p") &&
          /^(?:включите|(?:please )?enable) javascript[.!]?$/iu.test(notice.textContent.trim()))
        notice.remove();
    }
    for (const element of document.querySelectorAll(ignoredContent))
      element.remove();
    if (!document.body) throw new FetchError("article_not_found");
    const restriction = removeAccessPrompts(document);
    const articles = [...document.querySelectorAll("article")].filter(
      (node) => !node.parentElement.closest("article"),
    );
    const main = document.querySelector("main");
    const candidate =
      articles.length === 1 ? articles[0] : (main ?? document.body);
    const text = candidate.textContent.trim();
    const links = [...candidate.querySelectorAll("a")];
    const linkedText = links.reduce(
      (size, link) => size + link.textContent.trim().length,
      0,
    );
    const pageHeading = (
      document.querySelector("h1")?.textContent || sourceTitle
    ).trim();
    const nonArticleHeading =
      /^(главная(?: страница)?|каталог(?: товаров)?|публикации|список публикаций|новости|home|catalog|publications|latest posts)$/iu.test(
        pageHeading,
      );
    const loading = pendingText;
    const prose = candidate.cloneNode(true);
    if (candidate === document.body) {
      for (const header of prose.querySelectorAll('header')) header.remove();
    }
    removePendingText(prose, pendingText);
    const hasBody = hasProse(prose);
    if (
      nonArticleHeading ||
      articles.length > 1 ||
      (links.length >= 5 && linkedText / Math.max(1, text.length) > 0.6)
    )
      throw new FetchError("article_not_found");
    if (
      restriction &&
      (!hasBody ||
        (candidate === document.body && !candidate.querySelector("h2,pre,table")))
    )
      throw new FetchError(restriction);
    const shell = document.querySelector('article') ?? main ?? document.querySelector(
      '[aria-busy="true"],#root,#app,#__next',
    );
    const shellCopy = shell?.cloneNode(true);
    for (const heading of shellCopy?.querySelectorAll('h1,h2,h3,h4,h5,h6') ?? []) heading.remove();
    if (shellCopy) removePendingText(shellCopy, pendingText);
    const shellText = shellCopy?.textContent.trim() ?? "";
    if (candidate === document.body) {
      for (const heading of prose.querySelectorAll('h1,h2,h3,h4,h5,h6')) heading.remove();
      for (const node of prose.querySelectorAll('#root,#app,#__next,[aria-busy]'))
        if (!node.textContent.trim() || loading.test(node.textContent.trim())) node.remove();
    }
    const standaloneText = candidate === document.body ? prose.textContent.trim() : "";
    if (
      scripted && shell && !restriction &&
      (!standaloneText || loading.test(standaloneText)) &&
      (!hasBody || loading.test(text)) &&
      (!shellText || loading.test(shellText))
    )
      throw new FetchError("dynamic_shell");
    if (!text || (!hasBody && /^проверка$/iu.test(pageHeading)))
      throw new FetchError("article_not_found");
    const sources = [];
    for (const [index, img] of [
      ...candidate.querySelectorAll("img"),
    ].entries()) {
      const id = `${attemptNo}-${index + 1}`;
      const src = `/api/materials/${materialID}/resources/${id}`;
      let url = "";
      try {
        url = new URL(selectImage(img), baseURL).href;
      } catch {
        /* unavailable image */
      }
      sources.push({ id, src, url });
      const alt = img.getAttribute("alt") ?? "";
      for (const attr of [...img.attributes]) img.removeAttribute(attr.name);
      img.setAttribute("src", src);
      img.setAttribute("alt", alt);
    }
    for (const picture of candidate.querySelectorAll("picture")) {
      for (const source of picture.querySelectorAll("source")) source.remove();
      picture.replaceWith(...picture.childNodes);
    }
    const diagnostics = [];
    if (
      links.some((link) =>
        /^(читать (?:далее|полностью)|продолжение|read more|continue reading)$/iu.test(
          link.textContent.trim(),
        ),
      ) ||
      /^(анонс|teaser)$/iu.test(pageHeading)
    )
      diagnostics.push("teaser");
    if (restriction) diagnostics.push("access_restricted");
    const mediaLoss = !!candidate.querySelector("video,audio");
    for (const media of candidate.querySelectorAll("video,audio"))
      media.remove();
    // A single semantic article (or main with prose) is the recovery boundary.
    // Save it before Readability, which can promote a long cell to the top candidate
    // and discard the enclosing table (Mozilla #1048). Never append outside tables.
    const standaloneTable =
      candidate === document.body &&
      candidate.children.length === 2 &&
      [...candidate.children].every((node) =>
        ["H1", "TABLE"].includes(node.tagName),
      ) &&
      candidate.querySelectorAll("table").length === 1 &&
      !!candidate.querySelector("table thead th");
    const trusted =
      articles.length === 1 ||
      (main === candidate && hasBody) ||
      standaloneTable;
    const source = candidate.cloneNode(true);
    const resourceURLs = new Map(
      sources.map(({ src }) => [new URL(src, loaded.final_url).href, src]),
    );
    const article = new Readability(document, {
      charThreshold: 0,
      maxElemsToParse: limits.dom_nodes,
      serializer: (content) => {
        // Readability absolutizes src; restore only our preassigned resource URLs.
        for (const img of content.querySelectorAll("img[src]")) {
          const src = resourceURLs.get(img.getAttribute("src"));
          if (src) img.setAttribute("src", src);
        }
        return content.innerHTML;
      },
    }).parse();
    if (!article?.content) throw new FetchError("article_not_found");
    const clean = sanitize(
      trusted && source.querySelector("table,img,figure")
        ? source.innerHTML
        : article.content,
      dom.window,
      new Set(sources.map((source) => source.src)),
    );
    if (!clean.textContent.trim()) throw new FetchError("article_not_found");
    const retainedSources = sources.filter((source) =>
      clean.querySelector(`img[src="${source.src}"]`),
    );
    // Compare known semantic structures and text within the selected container.
    // shortcut: unmarked losses can be missed; extend the signals when the corpus exposes a new case.
    const structureTags = [
      "table",
      "thead",
      "th",
      "td",
      "h2",
      "h3",
      "ul",
      "ol",
      "li",
      "pre",
      "blockquote",
    ];
    const normalizedText = (value) => value.replace(/\s+/gu, " ").trim();
    const cleanText = normalizedText(clean.textContent);
    const lostText = [
      ...source.querySelectorAll("p,pre,li,blockquote,h2,h3"),
    ].some((node) => {
      const value = normalizedText(node.textContent);
      return value && !cleanText.includes(value);
    });
    if (
      mediaLoss ||
      retainedSources.length < sources.length ||
      lostText ||
      structureTags.some(
        (tag) =>
          clean.querySelectorAll(tag).length <
          source.querySelectorAll(tag).length,
      )
    )
      diagnostics.push("structure_loss");
    const html = clean.innerHTML;
    if (Buffer.byteLength(html) > limits.output_bytes)
      throw new FetchError("result_too_large");
    const finalURL = new URL(loaded.final_url);
    return {
      extractor_version:
        "html-v3/readability-0.6.0/jsdom-31.0.1/dompurify-3.5.1",
      final_url: finalURL.href,
      content_type: "text/html; charset=utf-8",
      title: (
        sourceTitle ||
        article.title?.trim() ||
        finalURL.host + finalURL.pathname
      ).slice(0, 512),
      html,
      sources: retainedSources,
      quality: diagnostics.length ? "partial" : "complete",
      diagnostics,
    };
  } finally {
    dom.window.close();
  }
}

function bestSrcset(value) {
  // shortcut: comma-separated candidates only, extend when the corpus needs embedded commas.
  return (value ?? "")
    .split(",")
    .map((part, index) => {
      const match = part.trim().match(/^(\S+)(?:\s+(\d+(?:\.\d+)?)([wx]))?$/u);
      return match
        ? { url: match[1], size: Number(match[2] ?? 1), index }
        : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.size - a.size || a.index - b.index)[0]?.url;
}
function selectImage(img) {
  const picture = img.closest("picture");
  if (picture)
    for (const source of picture.querySelectorAll("source")) {
      if (
        source.hasAttribute("type") &&
        !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(
          source.getAttribute("type").toLowerCase(),
        )
      )
        continue;
      const selected = bestSrcset(
        source.getAttribute("data-srcset") || source.getAttribute("srcset"),
      );
      if (selected) return selected;
    }
  const selected =
    bestSrcset(img.getAttribute("data-srcset")) ||
    img.getAttribute("data-src") ||
    img.getAttribute("data-original") ||
    img.getAttribute("data-lazy-src") ||
    bestSrcset(img.getAttribute("srcset")) ||
    img.getAttribute("src");
  if (!selected) throw new Error("missing image source");
  return selected;
}
