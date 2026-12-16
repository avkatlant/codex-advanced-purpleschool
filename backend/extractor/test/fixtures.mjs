import http from "node:http";
import https from "node:https";
import { gzipSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { articles } from "./articles.mjs";

export const MAX_HTML = 5 * 1024 * 1024;

export async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

export function close(server) {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(resolve));
}

export async function source() {
  const hits = new Map();
  const waiting = new Map();
  const recovered = new Set();
  let cert;
  function handler(req, res) {
    const url = new URL(req.url, "http://source.test");
    if (url.pathname === "/stats") {
      res.setHeader("Content-Type", "text/html");
      res.end(JSON.stringify(Object.fromEntries(hits)));
      return;
    }
    if (url.pathname === "/cert") { res.end(cert); return; }
    hits.set(url.pathname, (hits.get(url.pathname) ?? 0) + 1);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    if (url.pathname === "/browser/article") {
      res.end(`<article></article><script src="/redirect?to=/browser/script.js"></script>`); return;
    }
    if (url.pathname === "/browser/denied") {
      const targets = JSON.parse(url.searchParams.get("targets"));
      res.end(`<article></article><script>
        const targets = ${JSON.stringify(targets)};
        for (const target of targets) {
          const frame = document.createElement('iframe'); frame.src = target; document.body.append(frame);
          const script = document.createElement('script'); script.src = target; document.body.append(script);
          const image = new Image(); image.src = target;
        }
        Promise.allSettled(targets.map(url=>fetch(url))).then(()=>{
          const socket = new WebSocket('ws://source.test/browser-denied');
          socket.onerror = socket.onclose = ()=>{document.querySelector('article').id='done'; document.querySelector('article').textContent='Denied';};
        });
      </script>`); return;
    }
    if (url.pathname === "/browser/cors") {
      res.end(`<article></article><iframe src="https://alias.test/browser/frame"></iframe><script>
        let data, frame = false;
        function finish() { if (data && frame) { document.querySelector('article').textContent = data; document.querySelector('article').id='done'; } }
        addEventListener('message', event=>{ if(event.origin==='https://alias.test' && event.data==='frame') {frame=true; finish();} });
        Promise.all([
          fetch('https://alias.test/browser/data').then(r=>r.json()).then(d=>[d.host,d.sni,d.origin,d.cookie,d.authorization].join('|')),
          fetch('https://alias.test/browser/private-data').then(()=> 'cors-bypassed',()=> 'cors-denied')
        ]).then(parts=>{data=parts.join('|');finish();});
      </script>`); return;
    }
    if (url.pathname === "/browser/cors-redirect") {
      if (url.searchParams.get('allow') === '1') {
        res.setHeader('Access-Control-Allow-Origin', 'https://source.test');
        res.setHeader('Access-Control-Expose-Headers', 'X-Article');
      }
      res.setHeader('Set-Cookie', 'redirect=private');
      res.writeHead(302, {Location:'/browser/data'}).end(); return;
    }
    if (url.pathname === "/browser/cors-redirect-page") {
      res.end(`<article></article><script>
        Promise.all([
          fetch('https://alias.test/browser/cors-redirect?allow=1').then(async response=>{
            const data=await response.json();
            return [response.url,data.host,data.sni,data.origin,data.cookie,data.authorization].join('|');
          }),
          fetch('https://alias.test/browser/cors-redirect?allow=0').then(()=> 'cors-bypassed',()=> 'cors-denied')
        ]).then(parts=>{document.querySelector('article').textContent=parts.join('|');});
      </script>`); return;
    }
    if (url.pathname === "/browser/frame") {
      res.end(`<script>fetch('/browser/data').then(r=>r.json()).then(()=>parent.postMessage('frame','https://source.test'));</script>`); return;
    }
    if (url.pathname === "/browser/private-data") {
      res.setHeader("Content-Type", "application/json"); res.end('{"private":"not-readable-cross-origin"}'); return;
    }
    if (url.pathname === "/browser/script.js") {
      res.setHeader("Content-Type", "application/javascript");
      res.end(`fetch('/redirect?to=/browser/data').then(async response=>({data:await response.json(),url:response.url})).then(({data,url})=>{
        document.querySelector('article').textContent = data.text + '|' + location.origin + '|' + location.pathname + '|' + new URL(url).pathname;
      });`); return;
    }
    if (url.pathname === "/browser/data") {
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Access-Control-Allow-Origin", "https://source.test");
      res.setHeader("Set-Cookie", "upstream=private");
      res.end(JSON.stringify({text: "Текст из данных", host: req.headers.host, sni: req.socket.servername ?? "", origin: req.headers.origin ?? "", cookie: req.headers.cookie ?? "", authorization: req.headers.authorization ?? ""})); return;
    }
    if (url.pathname.startsWith("/images/")) {
      if (url.pathname.includes('missing')) { res.writeHead(404).end(); return; }
      if (url.pathname.includes('redirect')) { res.writeHead(302,{Location:url.searchParams.get('to') ?? '/images/ok.png'}).end(); return; }
      const size = Number(url.searchParams.get('size') ?? 512);
      res.setHeader('Content-Type', url.pathname.includes('wrong') ? 'image/jpeg' : 'image/png');
      const image = Buffer.alloc(size,0);
      Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b49444154789c636000020000050001a5f645400000000049454e44ae426082','hex').copy(image);
      if (url.pathname.includes('fake')) image.fill(97);
      if (url.pathname.includes('gzip')) {res.setHeader('Content-Encoding','gzip');res.end(gzipSync(image));} else res.end(image);
      return;
    }
    if (url.pathname.startsWith("/processing/")) {
      const kind = url.pathname.split("/")[2];
      if (kind === "fail" && !recovered.has(url.pathname)) { res.writeHead(503); res.end("PRIVATE INTERNAL RESPONSE"); return; }
      if (kind === "empty") { res.end("<html><body></body></html>"); return; }
      if (kind === "type") { res.setHeader("Content-Type", "application/pdf"); res.end("unsupported"); return; }
      if (kind === "big") { res.end(Buffer.alloc(MAX_HTML + 1, 97)); return; }
      if (kind === "gzip-big") { res.setHeader("Content-Encoding", "gzip"); res.end(gzipSync(Buffer.alloc(MAX_HTML + 1, 97))); return; }
      if (kind === "lying-length") { res.setHeader("Content-Length", 100); res.end("tiny"); return; }
      if (url.pathname.startsWith("/processing/drop/")) { req.socket.destroy(); return; }
      if (url.pathname.startsWith("/processing/slow/")) { res.write("<p>Waiting"); return; }
      if (kind === "hold" || (kind === "images-retry" && hits.get(url.pathname) > 1)) { res.flushHeaders(); waiting.set(url.pathname,res); res.once("close",()=>waiting.delete(url.pathname)); return; }
      res.end(articles["/"+kind] ?? articles["/article"]); return;
    }
    if (Object.hasOwn(articles, url.pathname)) { res.end(articles[url.pathname]); return; }
    switch (url.pathname) {
      case "/redirect":
        res.writeHead(302, { Location: url.searchParams.get("to") });
        res.end();
        break;
      case "/loop": res.writeHead(302, { Location: "/loop" }); res.end(); break;
      case "/drop": req.socket.destroy(); break;
      case "/slow": res.write("<p>not finished"); break;
      case "/fail": res.writeHead(503); res.end("PRIVATE INTERNAL RESPONSE"); break;
      case "/limit": res.end(Buffer.alloc(MAX_HTML, 97)); break;
      case "/big": res.write(Buffer.alloc(MAX_HTML, 97)); res.end("x"); break;
      case "/gzip-limit":
      case "/gzip-big":
        res.setHeader("Content-Encoding", "gzip");
        res.end(gzipSync(Buffer.alloc(MAX_HTML + Number(url.pathname === "/gzip-big"), 97)));
        break;
      case "/lying-length": res.setHeader("Content-Length", MAX_HTML + 100); res.end("tiny"); break;
      default: res.end(`<p>Статья|${req.headers.host}|${req.socket.servername ?? ""}</p>`);
    }
  }
  const directory = mkdtempSync(join(tmpdir(), "readlater-tls-"));
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=source.test", "-addext", "subjectAltName=DNS:source.test,DNS:alias.test", "-keyout", join(directory, "key.pem"), "-out", join(directory, "cert.pem")], { stdio: "ignore" });
    cert = readFileSync(join(directory, "cert.pem"));
    const plain = http.createServer(handler);
    const secure = https.createServer({ key: readFileSync(join(directory, "key.pem")), cert }, handler);
    await listen(plain);
    await listen(secure);
    return { plain, secure, cert, hits, waiting, recovered, handler, directory };
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

export async function closeSource(fixture) {
  await Promise.all([close(fixture.plain), close(fixture.secure)]);
  rmSync(fixture.directory, { recursive: true, force: true });
}
