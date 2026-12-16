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

// Keep inline markup within one message and split on both sides of nested blocks.
function accessMessages(document, blocks) {
  const messages = [];
  const { ELEMENT_NODE, TEXT_NODE } = document.defaultView.Node;
  const walker = document.createTreeWalker(document.body);
  let current;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.nodeType === ELEMENT_NODE && node.matches(blocks)) {
      current = null;
    } else if (node.nodeType === TEXT_NODE || node.nodeName === "BR") {
      const block = node.parentElement.closest(blocks);
      if (!current || current.block !== block) {
        current = { block, nodes: [], text: "" };
        messages.push(current);
      }
      current.nodes.push(node);
      current.text += node.nodeName === "BR" ? " " : node.data;
    }
  }
  return messages;
}

function removePromptSuffix(nodes, offset) {
  for (const node of nodes) {
    if (node.nodeName === "BR") {
      if (offset > 0) offset--;
      else node.remove();
    } else if (offset >= node.length) {
      offset -= node.length;
    } else {
      node.deleteData(offset, node.length - offset);
      offset = 0;
    }
  }
}

function accessPromptIndex(text, matches) {
  for (const sentence of text.matchAll(/[^.!?…]+[.!?…]*/gu)) {
    const value = sentence[0];
    if (matches(value.replace(/\s+/gu, " ").trim()))
      return sentence.index + value.search(/\S/u);
  }
  return -1;
}

function requiresAccess(value) {
  if (value.includes("?") || /не (?:нужна|необходима|требуется) (?:платная )?подписка/iu.test(value))
    return false;
  const invitation =
    /(?:для продолжения|чтобы (?:читать|продолжить)).{0,80}?(?:подпишитесь|войдите)|(?:войти|войдите),? чтобы (?:читать|продолжить)|(?:sign in|log in|subscribe) to (?:read|continue)/iu;
  const withoutTerm = value.replace(
    / на (?:\d+ )?(?:день|дня|дней|недел[юиь]|месяц(?:а|ев)?|квартал(?:а|ов)?|год(?:а)?|лет)(?=[.!… ]|$)/iu,
    "",
  );
  const subscription =
    /^(?:(?:для (?:чтения|продолжения)|чтобы (?:читать|продолжить)).{0,60}?[ ,])?(?:оформите|нужна|необходима|требуется) (?:платн(?:ая|ую) )?подписк[ау](?: (?:для чтения|для продолжения|чтобы читать).*)?[.!…]*$/iu;
  return invitation.test(value) || subscription.test(withoutTerm);
}

function removeAccessPrompts(document) {
  const sidebars = 'aside,[role="complementary"]';
  const outsideSidebar = (node) => !node.closest(sidebars);
  const article = [...document.querySelectorAll("article")].find(outsideSidebar);
  const content = article ?? [...document.querySelectorAll("main")].find(outsideSidebar);
  for (const aside of document.querySelectorAll(sidebars))
    if (!content?.contains(aside)) aside.remove();
  if (content) {
    for (const form of document.querySelectorAll("header form"))
      if (!content.contains(form)) form.remove();
  }
  const challengeSelector =
    '#challenge,[id*="captcha" i],[class*="captcha" i],iframe[src*="captcha" i],.cf-turnstile';
  const wallSelector =
    '.paywall,.subscription-wall,[data-paywall],input[type="password"]';
  const challengePrompt =
    /verify (?:that )?you are (?:a )?human|(?:подтвердите|докажите),? что вы (?:человек|не робот)/iu;
  const challengeLabel = /^(?:я не робот|i[’']m not a robot)[.!]?$/iu;
  const challengeStatus =
    /^(?:please wait|just a moment|checking your browser|verifying|complete (?:the )?security check|(?:пожалуйста,? )?подождите|проверяем ваш браузер|(?:для продолжения,? |чтобы продолжить,? )?пройдите проверку)(?![\p{L}\p{N}])/iu;
  const accountQuestion =
    /^(?:already (?:a subscriber|subscribed|have an account)|уже (?:есть подписка|подписаны|есть аккаунт))\?$/iu;
  const loginInstructions =
    /^(?:пожалуйста,?\s+)?(?:введите|укажите)\s+.*(?:пароль|логин|почт|для входа)|^(?:please\s+)?enter\s+.*(?:password|credentials|account details|email)/iu;
  const passwordHelp =
    /^(?:забыли (?:свой )?пароль|(?:восстановить|сбросить) пароль|forgot (?:your )?password|reset (?:your )?password)[?.!]?$/iu;
  const accessHeading =
    /^(войти|вход|авторизация|log ?in|sign in|подписка|оформите подписку|subscribe)$/iu;
  const promptText = (node) => node.textContent.replace(/\s+/gu, " ").trim();
  const headings = "h1,h2,h3,h4,h5,h6";
  const blocks = `body,p,div,section,article,main,aside,form,header,li,td,blockquote,hr,${headings}`;
  const messages = accessMessages(document, blocks);
  const heading = (document.querySelector("h1")?.textContent || document.title).trim();
  const scope = content ?? document.body;
  const loginHeading = accessHeading.test(heading);
  const formAction = [...scope.querySelectorAll("form button")].some((button) =>
    accessHeading.test(promptText(button)),
  );
  const challenge =
    document.querySelector(challengeSelector) ||
    messages.some(({ text }) => challengePrompt.test(text.replace(/\s+/gu, " "))) ||
    (!article && challengeLabel.test(promptText(document.body))) ||
    [...document.querySelectorAll('label,button,form,[role="checkbox"]')].some(
      (control) => challengeLabel.test(promptText(control)),
    );
  const wall = document.querySelector(wallSelector);
  const password = scope.querySelector('input[type="password"]');
  const loginForm =
    loginHeading &&
    (password ||
      scope.querySelector(
        'form input:is([autocomplete="username"],[name="username"],[name="login"])',
      ) ||
      (scope.querySelector('form input[type="email"]') &&
        messages.some(({ block, text }) =>
          scope.contains(block) &&
          loginInstructions.test(text.trim()) &&
          /account details|credentials|sign in|log in|для входа|логин|пароль/iu.test(text),
        )));
  for (const element of document.querySelectorAll(`form,iframe,${sidebars}`))
    element.remove();
  // Only a distinct descendant article is independent of an access widget.
  for (const element of document.body.querySelectorAll(
    `${challengeSelector},${wallSelector}`,
  )) {
    if (!element.querySelector("article")) element.remove();
  }
  const restricted =
    wall ||
    messages.some(({ text }) => accessPromptIndex(text, requiresAccess) >= 0) ||
    (!article && loginForm) ||
    ((formAction || loginHeading) && !hasProse(scope));
  if (!challenge && !restricted) return null;

  // Follow document order across header wrappers, stopping at the next section.
  for (const { block: heading, text } of messages) {
    if (!heading?.matches(headings) || !content?.contains(heading)) continue;
    const title = text.replace(/\s+/gu, " ").trim();
    if (
      title.search(challengePrompt) !== 0 &&
      accessPromptIndex(title, requiresAccess) !== 0 &&
      !(password && loginInstructions.test(title)) &&
      !(loginForm && accessHeading.test(title))
    )
      continue;
    const section = heading.closest("section,article,main");
    const range = document.createRange();
    range.selectNodeContents(section);
    range.setStartBefore(heading);
    const walker = document.createTreeWalker(
      section,
      document.defaultView.NodeFilter.SHOW_ELEMENT,
    );
    walker.currentNode = heading;
    while (walker.nextNode()) {
      if (walker.currentNode.matches(`article,section,${headings}`)) {
        range.setEndBefore(walker.currentNode);
        break;
      }
    }
    range.deleteContents();
  }

  // Match complete messages before removing links that supply part of a prompt.
  const isPrompt = (sentence) =>
    requiresAccess(sentence) ||
    (restricted && accountQuestion.test(sentence)) ||
    challengePrompt.test(sentence) ||
    (challenge && (challengeLabel.test(sentence) || challengeStatus.test(sentence))) ||
    ((password || loginForm) && (loginInstructions.test(sentence) || passwordHelp.test(sentence)));
  const inline = document.querySelectorAll("span,a,strong,em,b,i,button,label");
  const controls = [...inline].filter((element) => {
    if (element.querySelector(blocks)) return false;
    const value = promptText(element);
    return (
      accessPromptIndex(value, isPrompt) === 0 ||
      ((loginHeading || element.matches("button,a")) && accessHeading.test(value))
    );
  });
  for (const { nodes, text } of messages) {
    if (!nodes.some((node) => node.isConnected)) continue;
    const prompt = accessPromptIndex(text, isPrompt);
    if (prompt >= 0) removePromptSuffix(nodes, prompt);
  }
  for (const element of controls) element.remove();
  return challenge ? "challenge" : "access_restricted";
}

function hasProse(element) {
  return [...element.querySelectorAll("p,pre,td")].some((node) =>
    node.textContent.trim(),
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
    for (const element of document.querySelectorAll(
      'script,style,svg,math,object,embed,nav,footer,#comments,.comments,[role="navigation"],.advertisement,.advert,.ads,[data-ad],base',
    ))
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
    const hasBody = hasProse(candidate);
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
