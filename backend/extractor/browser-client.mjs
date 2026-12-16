import http from 'node:http';
import {readBytes, statuses} from './service.mjs';
import {FetchError} from './policy.mjs';

export async function renderArticle(loaded, deadline, signal) {
  const response = await new Promise((resolve, reject) => {
    const request = http.request({socketPath:'/run/browser/render.sock',path:'/render',method:'POST',agent:false,signal},resolve);
    request.once('error',reject);
    request.end(JSON.stringify({loaded,deadline}));
  });
  const result = JSON.parse((await readBytes(response,8*1024*1024)).toString());
  signal.throwIfAborted();
  if (response.statusCode !== 200)
    throw new FetchError(Object.hasOwn(statuses,result.code) ? result.code : 'processing_failed');
  if (typeof result.dom !== 'string' || typeof result.final_url !== 'string') throw new FetchError('processing_failed');
  return result;
}
