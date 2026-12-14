import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { harness } from './fixtures/harness.ts';

test('resume receives external failure details and preserves numbered attempts', () => {
  const h = harness('retry');
  const result = h.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(h.state().prompts.length, 2);
  assert.match(h.state().prompts[1], /EXTERNAL_CHECK_FAILURE/);
  const agents = h.state().calls.filter((call: { tool: string }) => call.tool === 'codex');
  assert.equal(agents[0].args.includes('resume'), false);
  assert.deepEqual(agents[1].args.slice(-3), ['resume', 'thread-1-1', '-']);
  const runs = join(h.repo, '.ralph/runs');
  assert.ok(existsSync(join(runs, readdirSync(runs)[0], 'issue-1/check-1.log')));
});

test('pre-commit failure is retried in the same issue branch', () => {
  const h = harness();
  const hook = join(h.repo, '.git/hooks/pre-commit');
  writeFileSync(hook, '#!/bin/sh\nif [ ! -f "$RALPH_TEST_STATE.hook" ]; then\n touch "$RALPH_TEST_STATE.hook"\n echo HOOK_FAILURE >&2\n exit 1\nfi\n');
  chmodSync(hook, 0o755);
  const result = h.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(h.state().prompts.length, 2);
  assert.match(h.state().prompts[1], /HOOK_FAILURE/);
});

test('successful formatting hook triggers checks on its final contents before publication', () => {
  const h = harness();
  const hook = join(h.repo, '.git/hooks/pre-commit');
  writeFileSync(hook, '#!/bin/sh\nif [ ! -f "$RALPH_TEST_STATE.hook" ]; then\n touch "$RALPH_TEST_STATE.hook"\n echo formatted > hook-result.txt\n git add hook-result.txt\nfi\n');
  chmodSync(hook, 0o755);
  const result = h.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(h.state().checks, 4);
  assert.match(h.state().prompts[1], /hook changed staged contents/);
  assert.equal(h.git('show', 'HEAD:hook-result.txt'), 'formatted');
});

