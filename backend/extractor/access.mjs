export function removeAccessPrompts(document) {
  // Keep inline markup within one message and split on both sides of nested blocks.
  function accessMessages(document, blocks) {
    const messages = [];
    const ELEMENT_NODE = 1, TEXT_NODE = 3;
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

  function hasProse(element) {
    return [...element.querySelectorAll("p,pre,td")].some((node) =>
      node.textContent.trim() && !/^(loading[.\s…]*|загрузка[.\s…]*)$/iu.test(node.textContent.trim()),
    );
  }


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
    (!article && (challengeLabel.test(promptText(document.body)) ||
      (/^(?:проверка|security check)$/iu.test(heading) &&
        messages.some(({ block, text }) =>
          scope.contains(block) && challengeLabel.test(text.replace(/\s+/gu, " ").trim()),
        )))) ||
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
      1,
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
