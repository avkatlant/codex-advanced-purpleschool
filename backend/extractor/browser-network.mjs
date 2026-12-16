import http from "node:http";
import { readBytes, statuses } from "./service.mjs";
import { FetchError, parseTarget } from "./policy.mjs";

// Only the Node broker can use this socket; Chromium has no network interface.
async function call(path, input, signal) {
  const response = await new Promise((resolve, reject) => {
    const request = http.request({socketPath:"/run/readlater/gateway.sock", path, method:"POST", agent:false, signal,
      headers:{"Content-Type":"application/json"}, maxHeaderSize:8192}, resolve);
    request.once("error", reject);
    request.end(JSON.stringify(input));
  });
  const result = JSON.parse((await readBytes(response,8*1024*1024)).toString());
  if (response.statusCode !== 200) throw new FetchError(Object.hasOwn(statuses,result.code) ? result.code : "fetch_failed");
  return result;
}

// CDP Fetch pauses every redirect; Playwright route only pauses the first URL.
// Nested target sessions also cover out-of-process cross-origin frames.
function attachTargets(root, onRequest, onError) {
  const pending = new Set();
  const track = promise => {
    pending.add(promise);
    promise.catch(onError).finally(()=>pending.delete(promise));
  };
  function wire(send, subscribe) {
    const children = new Map();
    subscribe('Fetch.requestPaused', event=>track(onRequest({send},event)));
    subscribe('Target.attachedToTarget', ({sessionId}) => {
      let sequence = 0;
      let detached = false;
      let dispose;
      const replies = new Map();
      const listeners = new Map();
      const child = {
        send(method, params = {}) {
          if (detached) return Promise.reject(new Error("browser_target_closed"));
          return new Promise((resolve,reject)=>{
            const id = ++sequence;
            replies.set(id,{resolve,reject});
            send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({id,method,params})}).catch(error=>{
              replies.delete(id); reject(error);
            });
          });
        },
        receive(message) {
          const event = JSON.parse(message);
          if (event.id) {
            const reply = replies.get(event.id);
            replies.delete(event.id);
            if (event.error) reply?.reject(new Error('browser_protocol_failed'));
            else reply?.resolve(event.result);
          } else listeners.get(event.method)?.(event.params);
        },
        detached() {
          detached = true;
          dispose?.();
          for (const reply of replies.values()) reply.reject(new Error('browser_target_closed'));
          replies.clear();
        },
      };
      children.set(sessionId,child);
      dispose = wire(child.send,(method,callback)=>listeners.set(method,callback));
      track((async()=>{
        await child.send('Fetch.enable',{patterns:[{urlPattern:'*',requestStage:'Request'}]});
        await child.send('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:false,
          filter:[{type:'iframe'},{exclude:true}]});
        await child.send('Runtime.runIfWaitingForDebugger');
      })());
    });
    subscribe('Target.receivedMessageFromTarget', ({sessionId,message})=>children.get(sessionId)?.receive(message));
    subscribe('Target.detachedFromTarget', ({sessionId})=>{ children.get(sessionId)?.detached(); children.delete(sessionId); });
    return ()=>{ for (const child of children.values()) child.detached(); children.clear(); };
  }
  const dispose = wire((method,params)=>root.send(method,params),(method,callback)=>root.on(method,callback));
  return {pending, dispose};
}

export async function connectBrowserGateway(page, context, {signal, deadline, limits, initialDocument}) {
  const {session} = await call('/session',{deadline,limits},signal);
  let requests = 0;
  let tail = Promise.resolve();
  let failed;
  const redirects = new Map();
  const controller = new AbortController();
  const combined = AbortSignal.any([signal,controller.signal]);
  const cancelled = new Promise((_,reject)=>{
    combined.addEventListener('abort',()=>reject(combined.reason),{once:true});
    if (combined.aborted) reject(combined.reason);
  });
  cancelled.catch(()=>{});
  const closeSession = () => call('/close',{session,deadline:new Date(Date.now()+1000).toISOString()},AbortSignal.timeout(1000)).catch(()=>{});
  const abort = () => { void closeSession(); };
  combined.addEventListener('abort',abort,{once:true});
  const root = await context.newCDPSession(page).catch(async error => {
    controller.abort(error);
    combined.removeEventListener('abort',abort);
    await closeSession();
    throw error;
  });
  const fail = error => {
    if (!combined.aborted) { failed = error; controller.abort(error); }
  };
  const targets = attachTargets(root, async (client,event)=>{
    const previousOperation = tail;
    let release;
    tail = new Promise(resolve=>{ release = resolve; });
    try {
      if (++requests > 100) throw new FetchError('browser_limit');
      await previousOperation;
      combined.throwIfAborted();
      const target = parseTarget(event.request.url);
      if (event.request.method !== 'GET' || !['Document','Script','Fetch','XHR','Stylesheet','Image'].includes(event.resourceType)) throw new FetchError('invalid_request');
      const hops = event.redirectedRequestId ? (redirects.get(event.redirectedRequestId) ?? 0)+1 : 0;
      redirects.set(event.requestId,hops);
      if (hops > 5) throw new FetchError('redirect_limit');
      const origin = Object.entries(event.request.headers).find(([name])=>name.toLowerCase()==='origin')?.[1];
      let result;
      if (initialDocument && event.resourceType === 'Document' && target.href === initialDocument.final_url) {
        result = {status:200, headers:{...initialDocument.headers, 'content-type':initialDocument.content_type}, body_base64:initialDocument.body_base64};
        initialDocument = undefined;
      } else result = await call('/fetch',{session,url:target.href,origin,deadline},combined);
      await client.send('Fetch.fulfillRequest',{requestId:event.requestId,responseCode:result.status,
        responseHeaders:Object.entries(result.headers).map(([name,value])=>({name,value})),body:result.body_base64});
    } catch (error) {
      if (error instanceof FetchError && ['browser_limit','redirect_limit'].includes(error.code)) fail(error);
      await client.send('Fetch.failRequest',{requestId:event.requestId,errorReason:'BlockedByClient'}).catch(()=>{});
    } finally { release(); }
  },fail);
  try {
    await context.routeWebSocket('**/*',socket=>socket.close());
    context.on('page', popup=>{ void popup.close().catch(()=>{}); });
    await root.send('Fetch.enable',{patterns:[{urlPattern:'*',requestStage:'Request'}]});
    await root.send('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:false,
      filter:[{type:'iframe'},{exclude:true}]});
    await Promise.all([...targets.pending]);
    combined.throwIfAborted();
  } catch (error) {
    controller.abort(error);
    combined.removeEventListener('abort',abort);
    await closeSession();
    targets.dispose();
    await root.detach().catch(()=>{});
    throw error;
  }
  return {
    check() { if (failed) throw failed; combined.throwIfAborted(); },
    wait(operation) { return Promise.race([operation,cancelled]); },
    async close() {
      controller.abort(new Error('browser_closed'));
      combined.removeEventListener('abort',abort);
      await closeSession();
      await context.close().catch(()=>{});
      // Closing a target may drop its final CDP replies; release those waiters too.
      targets.dispose();
      await root.detach().catch(()=>{});
      await Promise.allSettled([...targets.pending]);
    },
  };
}
