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
      for(const element of dom.window.document.body.querySelectorAll('*')) for(const attribute of element.attributes) assert.ok(['href','title','rel'].includes(attribute.name),attribute.name);
      for(const link of dom.window.document.querySelectorAll('a[href]')) {assert.match(link.getAttribute('href'),/^https?:\/\//);assert.equal(link.rel,'noopener noreferrer');}
      assert.ok(!clean.includes('javascript:'));
    } finally {dom.window.close();}
  }
  const clean=sanitizeHTML(attacks);
  assert.ok(clean.includes('Безопасный текст'));
  assert.ok(clean.includes('<code>x = 1</code>'));
  assert.ok(clean.includes('href="https://example.com/"'));
});
