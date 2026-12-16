import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import timers from 'node:timers/promises';
import { NetworkError, retryNetwork } from './exec.ts';
import { harness } from './fixtures/harness.ts';

test('a failed push resumes at the saved merge and refuses a different HEAD', () => {
  const h = harness();
  const phase = 'ralph/phase-2';
  h.git('switch', '-c', phase);
  h.git('push', 'origin', phase);
  const hook = join(h.repo, '.git/hooks/pre-push');
  writeFileSync(hook, '#!/bin/sh\necho "Permission denied (publickey)" >&2\nexit 1\n', { mode: 0o755 });
  const first = h.run();
  assert.equal(first.status, 1, first.stdout);
  assert.match(readFileSync(first.stdout.trim().split('\n').at(-1)!, 'utf8'), /authentication_error/);
  const pending = join(h.repo, '.ralph/pending-ralph%2Fphase-2.json');
  const sha = h.git('rev-parse', 'HEAD');
  assert.equal(JSON.parse(readFileSync(pending, 'utf8')).sha, sha);
  writeFileSync(hook, '#!/bin/sh\nexit 0\n');
  h.git('switch', 'main');
  assert.equal(h.run().status, 1);
  assert.deepEqual(h.state().closed, []);
  h.git('switch', phase);
  const resumed = h.run();
  assert.equal(resumed.status, 0, resumed.stdout);
  assert.equal(h.git('rev-parse', 'origin/' + phase), sha);
  assert.equal(h.state().prompts.length, 1);
  assert.deepEqual(h.state().closed, [1]);
  assert.equal(existsSync(pending), false);
});

test('lost response after posting a close comment retries without a duplicate', () => {
  const h = harness();
  writeFileSync(h.env.RALPH_TEST_STATE, JSON.stringify({ ...h.state(), closeTimeout: true }));
  const result = h.run();
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /network_error.*повтор 1\/5/);
  const closes = h.state().calls.filter(({ args }: { args: string[] }) => args[1] === 'close');
  assert.equal(closes.length, 2);
  assert.deepEqual(closes[1].args, ['issue', 'close', '1']);
  assert.deepEqual(h.state().closed, [1]);
  assert.equal(h.state().prompts.length, 1);
});

test('network failures stop after five backoffs and preserve the original error', async t => {
  const delays: number[] = [];
  t.mock.method(timers, 'setTimeout', async (ms: number) => { delays.push(ms); });
  const failure = new NetworkError('Connection closed by host port 22');
  let calls = 0;
  await assert.rejects(retryNetwork({ cwd: '.' }, async () => {
    calls++;
    throw failure;
  }), error => error === failure);
  assert.equal(calls, 6);
  assert.deepEqual(delays.map(ms => Math.floor(ms / 1000)), [5, 10, 20, 40, 80]);
});
