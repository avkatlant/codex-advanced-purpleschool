import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { harness } from './fixtures/harness.ts';

for (const status of ['blocked', 'failed']) {
  test(`${status} after resume follows the initial report handling`, () => {
    const h = harness();
    writeFileSync(h.env.RALPH_TEST_STATE, JSON.stringify({ ...h.state(), failChecks: 2, resumeStatus: status }));
    const result = h.run();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(h.state().prompts.length, 2);
    assert.equal(h.state().checks, 2);
    assert.deepEqual(h.state().closed, []);
    if (status === 'blocked') {
      assert.match(h.git('stash', 'list'), /ralph blocked issue-1/);
      assert.equal(h.git('branch', '--show-current'), 'ralph/phase-2');
      assert.deepEqual(h.state().labels, [{ name: 'blocked' }]);
    } else {
      assert.equal(h.git('branch', '--show-current'), 'ralph/phase-2');
      assert.match(h.git('stash', 'list'), /ralph failed #1/);
    }
  });
}

test('maxFixAttempts counts returns, excluding the initial launch', () => {
  const h = harness('red');
  const path = join(h.repo, 'tools/ralph/ralph.config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...config, maxFixAttempts: 1 }));
  h.git('add', '.'); h.git('commit', '-m', 'Set fix limit');
  h.git('push', 'origin', 'main');
  const result = h.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(h.state().prompts.length, 2);
  assert.equal(h.state().checks, 4);
  assert.deepEqual(h.state().closed, []);
  assert.ok(h.state().calls.some((call: { tool: string; args: string[] }) =>
    call.tool === 'gh' && call.args[1] === 'comment' && call.args.at(-1)!.includes('исчерпан лимит возвратов на исправление (1)')));
});

test('invalid maxFixAttempts is rejected before GitHub or Codex', () => {
  const h = harness();
  const path = join(h.repo, 'tools/ralph/ralph.config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  for (const value of [undefined, 0, -1, 1.5, '3', 9007199254740992]) {
    writeFileSync(path, JSON.stringify({ ...config, maxFixAttempts: value }));
    const result = h.run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid Ralph config/);
  }
  assert.deepEqual(h.state().calls, []);
});
