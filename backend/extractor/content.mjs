export const ignoredContent = 'script,style,noscript,svg,math,object,embed,nav,footer,#comments,.comments,[role="navigation"],.advertisement,.advert,.ads,[data-ad],base';

export const pendingText = /^(?:loading|загрузка|please wait|just a moment|checking your browser|verifying|complete (?:the )?security check|(?:пожалуйста,? )?подождите|проверяем ваш браузер|(?:для продолжения,? |чтобы продолжить,? )?пройдите проверку)[.\s…!]*$/iu;

export function removePendingText(root, pending) {
  for (const node of root.querySelectorAll('p,pre,td,div,section,span'))
    if (pending.test(node.textContent.trim())) node.textContent = "";
}
