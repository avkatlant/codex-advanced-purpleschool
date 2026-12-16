import {lstat, unlink} from 'node:fs/promises';
import {renderURL} from './browser.mjs';
import {createService, MAX_HTML} from './service.mjs';
import {FetchError, parseTarget} from './policy.mjs';

const path = '/run/browser/render.sock';
try {
  if (!(await lstat(path)).isSocket()) throw new Error('invalid_socket');
  await unlink(path);
} catch (error) { if (error.code !== 'ENOENT') throw error; }
createService('/render', async ({loaded,deadline}, signal) => {
  if (!loaded || typeof loaded.body_base64 !== 'string' || Buffer.byteLength(loaded.body_base64,'base64') > MAX_HTML ||
      !['text/html','application/xhtml+xml'].includes(loaded.content_type?.split(';')[0].trim().toLowerCase()))
    throw new FetchError('invalid_request');
  parseTarget(loaded.final_url);
  try {
    return await renderURL(loaded.final_url,{initialDocument:loaded,stabilize:true,timeout:30000,deadline,signal});
  } catch (error) {
    if (['browser_timeout','deadline_exceeded'].includes(error.message)) throw new FetchError('deadline_exceeded');
    if (error.message === 'dom_too_large') throw new FetchError('dom_too_large');
    throw error;
  }
}, {maxActive:3,bodyLimit:8*1024*1024}).listen(path);
