import {removePendingText, pendingText} from "../content.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { sanitizeHTML } from "../parse.mjs";
import { attacks } from "./articles.mjs";

test("final sanitized HTML has only article formatting and safe links, including after reparsing",()=>{
  for(const dirty of [attacks,'<svg><style><img src=x onerror=alert(1)></style></svg><p><a href="jav&#x61;script:alert(1)">bad</a>Текст</p>','<math><mtext><table><mglyph><style><!--</style><img title="--><img src=1 onerror=alert(1)>">']) {
    const clean=sanitizeHTML(dirty);
    const dom=new JSDOM(clean);
    try {
      assert.equal(dom.window.document.querySelector('script,style,form,input,iframe,svg,math,img,video,audio,object,embed,link,meta'),null);
      for(const element of dom.window.document.body.querySelectorAll('*')) for(const attribute of element.attributes) assert.ok(['href','title','rel','scope','colspan','rowspan','role','aria-label','tabindex'].includes(attribute.name),attribute.name);
      for(const link of dom.window.document.querySelectorAll('a[href]')) {assert.match(link.getAttribute('href'),/^https?:\/\//);assert.equal(link.rel,'noopener noreferrer');}
      assert.ok(!clean.includes('javascript:'));
    } finally {dom.window.close();}
  }
  const clean=sanitizeHTML(attacks);
  assert.ok(clean.includes('Безопасный текст'));
  assert.ok(clean.includes('<code>x = 1</code>'));
  assert.ok(clean.includes('href="https://example.com/"'));
});

test("nested table semantics survive but source layout, handlers and invalid spans do not",()=>{
  const html=sanitizeHTML('<table style="display:none" onclick="alert(1)"><caption>Данные</caption><thead><tr><th scope="col" colspan="2">Заголовок</th></tr></thead><tbody><tr><th scope="row" rowspan="2">Строка</th><td><table><tbody><tr><td>Вложенная</td></tr></tbody></table></td></tr><tr><td colspan="999999" rowspan="-1" scope="evil">Конец</td></tr></tbody></table>');
  assert.match(html,/<th scope="col" colspan="2">Заголовок/);
  assert.match(html,/<th scope="row" rowspan="2">Строка/);
  assert.doesNotMatch(html,/style=|onclick=|999999|rowspan="-1"|scope="evil"/);
  const dom=new JSDOM(html);
  try {
    assert.equal(dom.window.document.querySelectorAll('table').length,2);
    assert.equal(dom.window.document.querySelectorAll('div[role="region"][tabindex="0"][aria-label]').length,2);
    assert.ok(dom.window.document.querySelector('table td table'));
  } finally {dom.window.close();}
});

test('pending-text cleanup on a snapshot retains the application container',()=>{
  const dom=new JSDOM('<div id="root"><p>Загрузка…</p></div>');
  try {
    const root=dom.window.document.querySelector('#root');
    removePendingText(dom.window.document.body,pendingText);
    assert.equal(dom.window.document.querySelector('#root'),root);
    assert.equal(root.textContent,'');
  } finally {dom.window.close();}
});
