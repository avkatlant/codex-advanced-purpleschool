import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const input = (path, milliseconds=15000) => ({protocol_version:1,material_id:'0c2812a6-c041-45d2-8cf0-a0af6149b950',attempt_no:1,url:'http://source.test'+path,deadline:new Date(Date.now()+milliseconds).toISOString(),limits:{html_bytes:5242880,dom_nodes:20000,output_bytes:1048576}});
async function extract(path, milliseconds, signal) {
  const response = await fetch('http://127.0.0.1:8080/extract',{method:'POST',body:JSON.stringify(input(path,milliseconds)),signal});
  return {status:response.status,body:await response.json()};
}
async function stats() {
  const response = await fetch('http://127.0.0.1:8080/load',{method:'POST',body:JSON.stringify({url:'http://source.test/stats',deadline:new Date(Date.now()+3000).toISOString()})});
  return JSON.parse(Buffer.from((await response.json()).body_base64,'base64').toString());
}
test('real Chromium stabilizes phased text despite a permanent connection, with no document reload',async()=>{
  const before=await stats();
  const path='/processing/js-delayed/container';
  const result=await extract("/redirect?to="+encodeURIComponent(path));
  assert.equal(result.status,200);
  assert.match(result.body.html,/Первый этап текста/);
  assert.match(result.body.html,/СТАБИЛЬНЫЙ_ФИНАЛ/);
  assert.doesNotMatch(result.body.html,/<script|aria-busy|Загрузка/);
  assert.equal(result.body.final_url,'http://source.test'+path);
  assert.match(result.body.html,/href="http:\/\/source.test\/processing\/js-delayed\/relative"/);
  assert.equal(result.body.html_sha256,createHash('sha256').update(result.body.html).digest('hex'));
  const after=await stats();
  for(const key of [path,'/javascript.js','/javascript-stream']) assert.equal(after[key],(before[key]??0)+1,key);
});
test('dynamic barriers use precise errors and never return verification text',async()=>{
  for(const [kind,code] of [['login','access_restricted'],['subscription','access_restricted'],['challenge','challenge'],['robot-label','challenge']]) {
    const path='/processing/js-'+kind+'/container';
    assert.deepEqual(await extract(path),{status:422,body:{code}});
    assert.equal((await stats())[path],1);
  }
});
test('deadline and disconnect release browser and extractor slots without a late result',{timeout:25000},async()=>{
  assert.deepEqual(await extract('/processing/js-forever/timeout',2500),{status:408,body:{code:'deadline_exceeded'}});
  assert.equal((await extract('/short')).status,200);
  const controller=new AbortController();
  const before=await stats();
  const pending=extract('/processing/js-forever/cancel',15000,controller.signal).catch(error=>error);
  for (let count=0;count<100;count++) {
    if (((await stats())['/javascript.js']??0) > (before['/javascript.js']??0)) break;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.ok(((await stats())['/javascript.js']??0) > (before['/javascript.js']??0));
  controller.abort(); await pending;
  assert.equal((await extract('/processing/js-delayed/after-cancel')).status,200);
});

test('the reused successful document retains source CSP without refetching or running denied scripts',async()=>{
  const before=await stats();
  assert.deepEqual(await extract('/processing/js-csp/container',3000),{status:408,body:{code:'deadline_exceeded'}});
  const after=await stats();
  assert.equal(after['/processing/js-csp/container'],1);
  assert.equal(after['/javascript.js'],before['/javascript.js']);
});

test('constant header cannot finish an empty app shell before its delayed article',async()=>{
  const path='/processing/js-header/container';
  const result=await extract(path);
  assert.equal(result.status,200);
  assert.match(result.body.html,/СТАБИЛЬНЫЙ_ФИНАЛ/);
  assert.doesNotMatch(result.body.html,/ПОСТОЯННАЯ_ШАПКА/);
  assert.equal((await stats())[path],1);
});
test('access barriers outside an unchanged empty main return exact errors, not timeout',async()=>{
  for(const [kind,code] of [['login','access_restricted'],['subscription','access_restricted'],['challenge','challenge']]) {
    const path='/processing/js-outside-'+kind+'/container';
    assert.deepEqual(await extract(path),{status:422,body:{code}});
    assert.equal((await stats())[path],1);
  }
});

test('header paragraphs do not suppress rendering of an empty application root',async()=>{
  const path='/processing/js-header-paragraph/container';
  const result=await extract(path);
  assert.equal(result.status,200);
  assert.match(result.body.html,/СТАБИЛЬНЫЙ_ФИНАЛ/);
  assert.equal((await stats())[path],1);
});
test('busy-only containers remain observable after removing or clearing aria-busy',async()=>{
  for(const kind of ['remove','false']) {
    const path='/processing/js-busy-'+kind+'/container';
    const result=await extract(path);
    assert.equal(result.status,200);
    assert.match(result.body.html,/ТЕКСТ_БЕЗ_BUSY/);
    assert.equal((await stats())[path],1);
  }
});
test('loading paragraphs are not readable partials when an external access barrier appears',async()=>{
  for(const [kind,code] of [['login','access_restricted'],['subscription','access_restricted'],['challenge','challenge']]) {
    const path='/processing/js-outside-loading-'+kind+'/container';
    assert.deepEqual(await extract(path),{status:422,body:{code}});
    assert.equal((await stats())[path],1);
  }
});

test('noscript fallback inside or outside the app does not block the dynamic article',async()=>{
  for(const kind of ['inside','outside']) {
    const path='/processing/js-noscript-'+kind+'/container';
    const result=await extract(path);
    assert.equal(result.status,200);
    assert.match(result.body.html,/СТАБИЛЬНЫЙ_ФИНАЛ/);
    assert.doesNotMatch(result.body.html,/Включите JavaScript/);
    assert.equal((await stats())[path],1);
  }
});
test('a blocking widget script before main cannot capture article stabilization',async()=>{
  for(const kind of ['empty','text']) {
    const path='/processing/js-widget-'+kind+'/container';
    const result=await extract(path);
    assert.equal(result.status,200);
    assert.match(result.body.html,/СТАБИЛЬНЫЙ_ФИНАЛ/);
    assert.doesNotMatch(result.body.html,/ТЕКСТ_ВИДЖЕТА/);
    assert.equal((await stats())[path],1);
  }
});
test('a heading next to a loading paragraph is not article prose after a dynamic refusal',async()=>{
  for(const [kind,code] of [['login','access_restricted'],['subscription','access_restricted'],['challenge','challenge']]) {
    const path='/processing/js-outside-loading-heading-'+kind+'/container';
    assert.deepEqual(await extract(path),{status:422,body:{code}});
    assert.equal((await stats())[path],1);
  }
});

test('a heading alone cannot finish waiting before phased prose or challenge',async()=>{
  const path='/processing/js-title-text/container';
  const result=await extract(path);
  assert.equal(result.status,200);
  assert.match(result.body.html,/Первый этап текста/);
  assert.match(result.body.html,/СТАБИЛЬНЫЙ_ФИНАЛ/);
  assert.equal((await stats())[path],1);
  const challenge='/processing/js-title-challenge/container';
  assert.deepEqual(await extract(challenge),{status:422,body:{code:'challenge'}});
  assert.equal((await stats())[challenge],1);
});
test('sidebar articles cannot capture stabilization of the delayed main article',async()=>{
  for(const kind of ['aside','complementary']) {
    const path='/processing/js-side-'+kind+'/container';
    const result=await extract(path);
    assert.equal(result.status,200);
    assert.match(result.body.html,/СТАБИЛЬНЫЙ_ФИНАЛ/);
    assert.doesNotMatch(result.body.html,/РЕКОМЕНДАЦИЯ/);
    assert.equal((await stats())[path],1);
  }
});

test('initial headings with loading prose still render an article or a precise challenge',async()=>{
  const path='/processing/js-title-initial-text/container';
  const result=await extract(path);
  assert.equal(result.status,200);
  assert.match(result.body.html,/СТАБИЛЬНЫЙ_ФИНАЛ/);
  assert.doesNotMatch(result.body.html,/Загрузка/);
  assert.equal((await stats())[path],1);
  const denied='/processing/js-title-initial-challenge/container';
  assert.deepEqual(await extract(denied),{status:422,body:{code:'challenge'}});
  assert.equal((await stats())[denied],1);
});
test('ads and comments cannot capture or finish waiting before prose or challenge',async()=>{
  for(const kind of ['text','challenge','article-text','article-challenge']) {
    const path='/processing/js-ads-'+kind+'/container';
    const result=await extract(path);
    if(kind.endsWith('challenge')) assert.deepEqual(result,{status:422,body:{code:'challenge'}});
    else {
      assert.equal(result.status,200);
      assert.match(result.body.html,/СТАБИЛЬНЫЙ_ФИНАЛ/);
      assert.doesNotMatch(result.body.html,/РЕКЛАМНЫЙ_ТЕКСТ|КОММЕНТАРИЙ_ОЖИДАНИЯ|НАВИГАЦИЯ_ОЖИДАНИЯ/);
    }
    assert.equal((await stats())[path],1);
  }
});
test('replacing a busy shell with an ordinary element preserves phased article waiting',async()=>{
  const path='/processing/js-replace/container';
  const result=await extract(path);
  assert.equal(result.status,200);
  assert.match(result.body.html,/Первый этап текста/);
  assert.match(result.body.html,/СТАБИЛЬНЫЙ_ФИНАЛ/);
  assert.equal((await stats())[path],1);
});

test('constant search forms cannot finish waiting before phased prose or challenge',async()=>{
  const path='/processing/js-search-text/container';
  const result=await extract(path);
  assert.equal(result.status,200);
  assert.match(result.body.html,/Первый этап текста/);
  assert.match(result.body.html,/СТАБИЛЬНЫЙ_ФИНАЛ/);
  assert.doesNotMatch(result.body.html,/<form|Поиск/);
  assert.equal((await stats())[path],1);
  const denied='/processing/js-search-challenge/container';
  assert.deepEqual(await extract(denied),{status:422,body:{code:'challenge'}});
  assert.equal((await stats())[denied],1);
});

test('a second initially empty app can become the readable article without article/main',async()=>{
  const path='/processing/js-second-app/container';
  const result=await extract(path);
  assert.equal(result.status,200);
  assert.match(result.body.html,/Первый этап текста/);
  assert.match(result.body.html,/СТАБИЛЬНЫЙ_ФИНАЛ/);
  assert.equal((await stats())[path],1);
});
test('an intermediate access-check status cannot publish before the delayed challenge',async()=>{
  const path='/processing/js-check-status/container';
  const result=await extract(path);
  assert.deepEqual(result,{status:422,body:{code:'challenge'}});
  assert.equal((await stats())[path],1);
});

test('separate access-check statuses cannot publish before the delayed challenge',async()=>{
  const path='/processing/js-check-statuses/container';
  assert.deepEqual(await extract(path),{status:422,body:{code:'challenge'}});
  assert.equal((await stats())[path],1);
});

test('a div app containing a loading paragraph retains its identity and renders once',async()=>{
  const path='/processing/js-loading-div/container';
  const before=await stats();
  const result=await extract(path);
  assert.equal(result.status,200);
  assert.match(result.body.html,/Первый этап текста/);
  assert.match(result.body.html,/СТАБИЛЬНЫЙ_ФИНАЛ/);
  const after=await stats();
  assert.equal(after[path],1);
  assert.equal(after['/javascript.js'],(before['/javascript.js']??0)+1);
});

test('dynamic illustrations use final URL, formatting, sanitization and phase 2 image budgets', {timeout:120000}, async()=>{
  for (const [kind, quality, count] of [
    ['formatted','complete',1], ['lazy','complete',1], ['srcset','complete',1],
    ['picture','complete',1], ['combined','complete',1], ['retry','partial',1],
    ['loss','partial',1], ['large','partial',0], ['count','partial',100], ['total','partial',4],
  ]) {
    const path='/processing/js-images-'+kind+'/container';
    const result=await extract('/redirect?to='+encodeURIComponent(path),30000);
    assert.equal(result.status,200,kind);
    assert.equal(result.body.final_url,'http://source.test'+path);
    assert.equal(result.body.quality,quality,kind);
    assert.equal(result.body.resources.length,count,kind);
    if (['formatted','lazy','srcset','picture','combined'].includes(kind)) {
      const image = Buffer.from(result.body.resources[0].data,'base64');
      assert.equal(image.length,512,kind);
      assert.equal(image[511],3,kind+' must save the full image, not placeholder/small');
      assert.equal(result.body.resources[0].sha256,createHash('sha256').update(image).digest('hex'));
    }
    assert.match(result.body.html,/Подпись иллюстрации/);
    assert.doesNotMatch(result.body.html,/<script|<iframe|<video|onclick=|srcset|data-src|src="https?:/);
    if(kind==='formatted') {
      const hits = await stats();
      assert.ok(hits['/processing/js-images-formatted/illustration.png'] > 0);
      assert.equal(hits['/illustration.png'] ?? 0,0,'must resolve against final article URL, not /redirect');
      assert.match(result.body.html,/<h2>Раздел JS<\/h2>/);
      assert.match(result.body.html,/<pre><code>const dynamic = 31;/);
      assert.match(result.body.html,/<table/);
      assert.match(result.body.html,/Значение JS/);
    }
    assert.equal(result.body.html_sha256,createHash('sha256').update(result.body.html).digest('hex'));
    assert.equal((await stats())[path],1);
  }
  assert.deepEqual(await extract('/processing/gzip-big/js-input'),{status:413,body:{code:'html_too_large'}});
});
