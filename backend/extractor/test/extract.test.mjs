import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import { setTimeout as delay } from "node:timers/promises";
import { createLoader } from "../loader.mjs";
import { createGateway } from "../gateway.mjs";
import { source, closeSource, close, listen } from "./fixtures.mjs";

let fixture, gateway, loader, endpoint;
const materialID = "0c2812a6-c041-45d2-8cf0-a0af6149b950";
const limits = {html_bytes:5242880, dom_nodes:20000, output_bytes:1048576};
before(async()=>{
  fixture=await source();
  gateway=createGateway({resolve:async()=>[{address:"127.0.0.1",family:4}],allowed:(address,host)=>address==="127.0.0.1"&&host==="source.test",port:()=>fixture.plain.address().port});
  loader=createLoader(await listen(gateway));
  endpoint=await listen(loader);
});
after(async()=>{await Promise.all([close(loader),close(gateway)]);await closeSource(fixture);});
function input(path="/article") { return {protocol_version:1,material_id:materialID,attempt_no:1,url:"http://source.test"+path,deadline:new Date(Date.now()+12000).toISOString(),limits}; }
async function extract(body, options={}) {
  const res=await fetch(endpoint+"/extract",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),...options});
  return {status:res.status,body:await res.json()};
}
test("extract admission reaches the bounded queue; expired and disconnected waiters never fetch", async () => {
  const stages = channel("readlater.processing");
  const events = [];
  const record = event => events.push(event);
  stages.subscribe(record);
  const active = new AbortController();
  const waiting = new AbortController();
  const waitFor = async predicate => {
    for (let i = 0; i < 200 && !predicate(); i++) await delay(10);
    assert.ok(predicate(), "expected processing stage");
  };
  const first = extract(input("/slow"), {signal:active.signal}).catch(error => error);
  let second, successor;
  try {
    await waitFor(() => fixture.hits.get("/slow") > 0);
    const hits = fixture.hits.get("/short") ?? 0;
    const expired = extract({...input("/short"), deadline:new Date(Date.now()+300).toISOString()});
    await waitFor(() => events.some(event => event.contour === "extract" && event.stage === "waiting"));
    const started = Date.now();
    assert.deepEqual(await extract(input("/short")), {status:429, body:{code:"busy"}});
    assert.ok(Date.now()-started < 1000);
    assert.deepEqual(await expired, {status:408, body:{code:"deadline_exceeded"}});
    events.length = 0;
    second = extract(input("/short"), {signal:waiting.signal}).catch(error => error);
    await waitFor(() => events.some(event => event.contour === "extract" && event.stage === "waiting"));
    waiting.abort();
    await second;
    await waitFor(() => events.some(event => event.contour === "extract" && event.waiting === 0));
    assert.equal(fixture.hits.get("/short") ?? 0, hits);
    events.length = 0;
    successor = extract(input("/short")).catch(error => error);
    await waitFor(() => events.some(event => event.contour === "extract" && event.stage === "waiting"));
    active.abort();
    await first;
    assert.equal((await successor).status, 200);
    await waitFor(() => events.some(event => event.contour === "extract" && event.active === 0));
    assert.equal(fixture.hits.get("/short"), hits+1);
    assert.ok(events.some(event => event.stage === "loading"));
    assert.ok(events.some(event => event.stage === "extracting"));
    for (const event of events) assert.deepEqual(Object.keys(event).sort(), ["active","contour","stage","waiting"]);
  } finally {
    active.abort(); waiting.abort();
    await Promise.all([first,second,successor]);
    stages.unsubscribe(record);
  }
});
test("versioned extract binds the result to the attempt and fetches exactly once without running resources",async()=>{
  const hits=fixture.hits.get("/article")??0;
  const result=await extract(input());
  assert.equal(result.status,200);
  assert.equal(result.body.protocol_version,1);
  assert.equal(result.body.material_id,materialID);
  assert.equal(result.body.attempt_no,1);
  assert.equal(result.body.final_url,"http://source.test/article");
  assert.equal(result.body.title,"Проверочная статья");
  assert.match(result.body.extractor_version,/readability-0\.6\.0/);
  assert.equal(result.body.quality,"complete");
  assert.equal(result.body.html_sha256,createHash("sha256").update(result.body.html).digest("hex"));
  assert.deepEqual(result.body.diagnostics,[]);
  for(const marker of ["Подзаголовок","ПУНКТ_СТАТЬИ","ЦИТАТА_СТАТЬИ","const sample = 42;"]) assert.ok(result.body.html.includes(marker));
  for(const marker of ["МЕНЮ_САЙТА","РЕКЛАМА_САЙТА","КОММЕНТАРИЙ_САЙТА","SCRIPT_EXECUTED","<script","<iframe","onclick=","style="]) assert.ok(!result.body.html.includes(marker),marker);
  assert.match(result.body.html,/href="http:\/\/source.test\/relative"/);
  assert.match(result.body.html,/rel="noopener noreferrer"/);
  assert.equal(fixture.hits.get("/article"),hits+1);
  assert.equal(fixture.hits.get("/forbidden-resource")??0,0);
});
test("short Russian text succeeds and a missing title uses domain/path",async()=>{
  const short=await extract(input("/short"));
  assert.equal(short.status,200);
  assert.ok(short.body.html.includes("Короткая заметка."));
  const fallback=await extract(input("/no-title"));
  assert.equal(fallback.status,200);
  assert.equal(fallback.body.title,"source.test/no-title");
});
test("empty/non-article pages and unsupported structure never become complete articles",async()=>{
  for(const path of ["/empty","/catalog","/home","/publications"]) assert.deepEqual(await extract(input(path)),{status:422,body:{code:"article_not_found"}});
  assert.equal((await extract(input("/image"))).body.quality,"partial");
});
test("invalid version, attempt, limits, and expired deadline fail before the source is fetched",async()=>{
  const hits=fixture.hits.get("/article")??0;
  for(const patch of [{protocol_version:2},{material_id:"not-an-id"},{attempt_no:0},{attempt_no:1.5},{limits:{}},{limits:{...limits,dom_nodes:20001}},{limits:{...limits,html_bytes:5242881}},{limits:{...limits,output_bytes:1048577}}]) assert.deepEqual(await extract({...input(),...patch}),{status:400,body:{code:"invalid_request"}});
  assert.deepEqual(await extract({...input(),deadline:new Date(0).toISOString()}),{status:408,body:{code:"deadline_exceeded"}});
  assert.equal(fixture.hits.get("/article")??0,hits);
});
test("caller limits bound HTML, DOM and the complete JSON response",async()=>{
  for(const [path,values,code] of [["/article",{html_bytes:64},"html_too_large"],["/many-nodes",{dom_nodes:100},"dom_too_large"],["/article",{output_bytes:64},"result_too_large"]]) assert.deepEqual(await extract({...input(path),limits:{...limits,...values}}),{status:413,body:{code}});
});
test("deadline cancels extraction and the next request still succeeds; network failure has no retry",async()=>{
  assert.deepEqual(await extract({...input("/many-nodes"),deadline:new Date(Date.now()+100).toISOString()}),{status:408,body:{code:"deadline_exceeded"}});
  assert.equal((await extract(input("/short"))).status,200);
  const hits=fixture.hits.get("/drop")??0;
  assert.deepEqual(await extract(input("/drop?secret=hidden")),{status:502,body:{code:"fetch_failed"}});
  assert.equal(fixture.hits.get("/drop"),hits+1);
  assert.equal((await extract(input("/redirect?to=/short"))).body.final_url,"http://source.test/short");
});

test("tables preserve headings, nesting, row order and cell boundaries after final sanitizing",async()=>{
  for(const length of [24,25,200]) {
    const result=await extract(input(`/table-${length}`));
    assert.equal(result.status,200);
    assert.equal(result.body.quality,"complete");
    assert.match(result.body.html,/<h2>Данные<\/h2>/);
    assert.match(result.body.html,/<table><caption>Измерения<\/caption><thead>/);
    assert.ok(result.body.html.includes(`<td>${"x".repeat(length)}<ul><li>Вложенный пункт</li></ul></td><td>9000</td><td>8000</td>`));
    assert.doesNotMatch(result.body.html,/ПОСТОРОННЯЯ_ТАБЛИЦА/);
    assert.equal(result.body.html_sha256,createHash("sha256").update(result.body.html).digest("hex"));
  }
});
test("explicit losses publish readable partials with bounded diagnostic codes",async()=>{
  for(const [path,reason] of [["/teaser","teaser"],["/partial","access_restricted"],["/loss","structure_loss"]]) {
    const result=await extract(input(path));
    assert.equal(result.status,200,path);
    assert.equal(result.body.quality,"partial",path);
    assert.deepEqual(result.body.diagnostics,[reason]);
    assert.doesNotMatch(result.body.html,/paywall|<video/);
  }
});
test("relative links honor only a safe base and never preserve dangerous schemes",async()=>{
  for(const [path,target] of [["/base","https://source.test/final/relative"],["/unsafe-base","http://source.test/relative"]]) {
    const result=await extract(input(path));
    assert.equal(result.status,200);
    assert.ok(result.body.html.includes(`href="${target}"`));
    assert.doesNotMatch(result.body.html,/javascript:|<base/);
  }
});

test("original table-only 24/25 fixtures retain the entire table instead of promoting a cell", async()=>{
  for(const length of [24,25]) {
    const result=await extract(input(`/bare-table-${length}`));
    assert.equal(result.status,200);
    assert.equal(result.body.quality,"complete");
    assert.ok(result.body.html.includes('<thead><tr><th>D</th><th>A</th><th>B</th></tr></thead>'));
    assert.equal((result.body.html.match(/<td>/g) ?? []).length,9);
    assert.ok(result.body.html.includes(`<td>${"x".repeat(length)}</td><td>9000</td><td>8000</td>`));
  }
});

test("ordinary, lazy, srcset, picture and combined images become private resources after final cleanup",async()=>{
  for(const kind of ['normal','lazy','srcset','picture','combined','all','unsafe-base','div-normal','div-lazy','div-srcset','div-picture','div-combined']) {
    const result=await extract(input('/images-'+kind));
    assert.equal(result.status,200,kind);
    assert.equal(result.body.quality,'complete',kind);
    assert.equal(result.body.resources.length,kind==='all'?4:1);
    assert.match(result.body.html,/<figure>/);
    assert.match(result.body.html,/<figcaption>Подпись иллюстрации<\/figcaption>/);
    assert.match(result.body.html,/alt="Описание"/);
    assert.doesNotMatch(result.body.html,/srcset|data-src|style=|<source|<picture|src="https?:|data:image/);
    for (const resource of result.body.resources) {
      assert.match(result.body.html,new RegExp(`/api/materials/${materialID}/resources/${resource.id}`));
      const bytes=Buffer.from(resource.data,'base64');
      assert.equal(bytes.length,512);
      assert.equal(resource.sha256,createHash('sha256').update(bytes).digest('hex'));
      assert.equal(resource.content_type,'image/png');
    }
  }
  assert.equal(fixture.hits.get('/images/placeholder.png')??0,0);
  assert.equal(fixture.hits.get('/images/small.png')??0,0);
});
test("missing and unsafe sources are partial with no external fallback or forbidden fetch",async()=>{
  const before=fixture.hits.get('/blocked')??0;
  for(const kind of ['missing','div-missing','unsafe','userinfo','private-base','mixed','scheme','redirect']) {
    const result=await extract(input('/images-'+kind));
    assert.equal(result.status,200,kind);
    assert.equal(result.body.quality,'partial',kind);
    assert.deepEqual(result.body.resources,[]);
    assert.doesNotMatch(result.body.html,/<img|src=|srcset|data-src/);
    assert.match(result.body.html,/Подпись иллюстрации/);
  }
  assert.equal(fixture.hits.get('/blocked')??0,before);
});

test("relative images use the final redirect URL",async()=>{
  const result=await extract(input('/redirect?to=/path/article'));
  assert.equal(result.status,200);
  assert.equal(result.body.final_url,'http://source.test/path/article');
  assert.equal(result.body.quality,'complete');
  assert.equal(result.body.resources.length,1);
});

test("images discarded by Readability cannot silently become a complete copy",async()=>{
  const before=fixture.hits.get('/images/removed.png')??0;
  const result=await extract(input('/images-div-loss'));
  assert.equal(result.status,200);
  assert.equal(result.body.quality,'partial');
  assert.deepEqual(result.body.diagnostics,['structure_loss']);
  assert.equal(result.body.resources.length,1);
  assert.match(result.body.html,/alt="Описание"/);
  assert.doesNotMatch(result.body.html,/Второстепенная|src="https?:/);
  assert.equal(fixture.hits.get('/images/removed.png')??0,before);
});

test("explicit access barriers return only a stable code or the readable fragment", async () => {
  for (const [code, paths] of Object.entries({
    access_restricted: [
      "/password-reset", "/subscription-necessary",
      "/login", "/signin", "/subscription", "/subscribe",
      "/subscription-widget", "/subscribe-form", "/nested-subscription",
      "/header-subscription", "/subscription-required",
      "/password-help", "/paid-subscription-only",
      "/subscription-followup", "/subscription-followup-ru",
      "/monthly-subscription",
      "/linked-login", "/linked-subscribe",
    ],
    challenge: [
      "/robot-only", "/robot-widget",
      "/challenge", "/challenge-widget", "/nested-challenge", "/verify",
      "/verify-article", "/verify-wait", "/verify-label", "/robot",
      "/header-verification", "/challenge-help",
      "/direct-challenge", "/break-challenge",
    ],
  })) {
    for (const path of paths)
      assert.deepEqual(await extract(input(path)), {status: 422, body: {code}}, path);
  }
  const {body} = await extract(input("/fragment"));
  assert.equal(body.quality, "partial");
  assert.match(body.html, /Доступный фрагмент/);
  assert.doesNotMatch(body.html, /Verify|PRIVATE|form/);
  assert.equal((await extract(input("/ordinary"))).body.quality, "complete");
});

test("independent login and newsletter forms do not restrict a short article", async () => {
  for (const path of ["/header-login", "/newsletter", "/newsletter-auth-topic"]) {
    const {body} = await extract(input(path));
    assert.equal(body.quality, "complete");
    assert.deepEqual(body.diagnostics, []);
    assert.match(body.html, /Короткая заметка/);
    assert.doesNotMatch(body.html, /Войти|Newsletter|Subscribe|form/);
  }
});

test("access topics in headings and robot references in prose are not barriers", async () => {
  for (const [path, text] of [
    ["/subscription-unnecessary", "Для продолжения чтения не необходима подписка."],
    ["/subscription-necessary-question", "Для продолжения чтения необходима подписка?"],
    ["/auth-topic", "Права доступа зависят от роли пользователя."],
    ["/subscription-topic", "Журналы доставляют по почте."],
    ["/robot-story", "Я не робот, мне тоже нужен отдых."],
    ["/robot-word", "Я не робототехник."],
    ["/challenge-story", "Короткая заметка о соревновании."],
    ["/unrelated-aside", "Короткая заметка."],
    ["/main-unrelated-aside", "Короткая заметка."],
    ["/no-subscription", "Для чтения не требуется подписка."],
    ["/no-subscription-needed", "Чтобы читать дальше, не нужна подписка."],
    ["/subscription-question", "Почему для чтения требуется подписка?"],
    ["/subscription-question-short", "Нужна подписка?"],
    ["/event-subscription", "Для получения уведомлений требуется подписка на события."],
    ["/event-subscription-short", "Нужна подписка на события браузера."],
    ["/search-auth-topic", "Права доступа зависят от роли пользователя."],
    ["/search-subscription-topic", "Журналы доставляют по почте."],
  ]) {
    const {status, body} = await extract(input(path));
    assert.equal(status, 200, path);
    assert.equal(body.quality, "complete");
    assert.deepEqual(body.diagnostics, []);
    assert.ok(body.html.includes(text));
  }
});

test("access markers preserve independent prose without service messages", async () => {
  for (const path of [
    "/robot-fragment", "/password-reset-fragment", "/subscription-necessary-fragment",
    "/body-wall", "/body-challenge", "/wrapped-challenge", "/wrapped-wall",
    "/inline-login", "/inline-subscribe", "/text-login", "/text-subscribe",
    "/aside-wall", "/aside-prompt", "/challenge-section",
    "/main-aside-wall", "/main-aside-prompt", "/header-fragment",
    "/password-fragment", "/paid-subscription",
    "/challenge-help-fragment", "/text-challenge", "/text-verify",
    "/mixed-challenge", "/mixed-subscription", "/monthly-fragment", "/yearly-fragment",
    "/break-fragment", "/linked-login-fragment", "/linked-subscribe-fragment",
  ]) {
    const {status, body} = await extract(input(path));
    assert.equal(status, 200, path);
    assert.equal(body.quality, "partial", path);
    assert.deepEqual(body.diagnostics, ["access_restricted"]);
    assert.match(body.html, /Доступный фрагмент/);
    if (path === "/text-subscribe" || path === "/text-verify")
      assert.match(body.html, /<strong>Доступный фрагмент\.<\/strong>/);
    if (path === "/header-fragment")
      assert.match(body.html, /Ещё один раздел/);
    assert.doesNotMatch(body.html, /Войти|Войдите|подождите|Verify|Subscribe|form|security check|оформите подписку|Choose your plan|password|платную подписку|Подтвердите|пройдите проверку/);
    assert.doesNotMatch(body.html, /что вы|человек|подписку на|Уже есть подписка|Оформите/);
    assert.doesNotMatch(body.html, /Я не робот|Забыли пароль|\/reset|необходима подписка/);
    if (path.startsWith("/linked-"))
      assert.doesNotMatch(body.html, /чтобы читать|to read more|href=/);
  }
});

test("a question remains readable before a separate subscription prompt", async () => {
  const {body} = await extract(input("/paid-subscription-question"));
  assert.equal(body.quality, "partial");
  assert.deepEqual(body.diagnostics, ["access_restricted"]);
  assert.match(body.html, /Почему нужна платная подписка\?/);
  assert.doesNotMatch(body.html, /Чтобы читать|оформите/);
});

test('standalone status examples remain intact in a complete static article',async()=>{
  const result=await extract(input('/pending-prose'));
  assert.equal(result.status,200);
  assert.equal(result.body.quality,'complete');
  assert.match(result.body.html,/<pre>Загрузка…<\/pre>/);
  assert.match(result.body.html,/<p>Пожалуйста, подождите…<\/p>/);
  assert.equal(result.body.html_sha256,createHash('sha256').update(result.body.html).digest('hex'));
});
