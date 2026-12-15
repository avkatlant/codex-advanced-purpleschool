import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { harness } from './fixtures/harness.ts';
const set = (h: ReturnType<typeof harness>, extra: object) => writeFileSync(h.env.RALPH_TEST_STATE, JSON.stringify({ ...h.state(), ...extra }));
const summary = (result: ReturnType<ReturnType<typeof harness>['run']>) => {
  const path = result.stdout.trim().split('\n').at(-1)!;
  assert.match(path, /summary\.md$/);
  return readFileSync(path, 'utf8');
};
test('preflight red stops before agent and preserves report', () => {
  const h = harness('done', 1, false, true); set(h, { preflightRed: true });
  const result = h.run();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(h.state().prompts.length, 0); assert.equal(h.state().preflightChecks, 2);
  assert.match(summary(result), /окружение или ветка фазы уже красные/);
  assert.match(readFileSync(join(result.stdout.trim().split('\n').at(-1)!, '../preflight.log'), 'utf8'), /EXTERNAL_CHECK_FAILURE/);
});
test('green preflight runs once before tasks and dry-run lists commands', () => {
  const h = harness('done', 2, false, true);
  const dry = h.run('--dry-run'); assert.match(dry.stdout, /Preflight.*preflight.log/);
  const result = h.run(); assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(h.state().preflightChecks, 2); assert.deepEqual(h.state().closed, [1, 2]);
  assert.match(summary(result), /задачи кончились/);
});
test('stale GitHub results do not repeat issues or stall a dependency chain', () => {
  const h = harness();
  const tasks = [22, 24, 25].map((number, index, numbers) => ({
    number, title: `Title ${number}`, labels: [],
    body: index ? `## Зависимости\n#${numbers[index - 1]}` : '',
  }));
  set(h, { tasks, staleIssues: true });
  const result = h.run('--max-iterations', '5');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(h.state().closed, [22, 24, 25]);
  assert.equal(h.state().prompts.length, 3);
  assert.match(summary(result), /задачи кончились/);
});
test('failed is stashed and next task succeeds; summary is PR body', () => {
  const h = harness('done', 2); set(h, { statuses: ['failed', 'done'] });
  const result = h.run(); assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(h.state().closed, [2]); assert.match(h.git('stash', 'list'), /ralph failed #1/);
  assert.equal(h.git('status', '--porcelain'), '');
  assert.equal(h.state().pr, summary(result));
  assert.ok(h.state().calls.some((call: { args: string[] }) => call.args.at(-1)?.includes('git stash apply ')));
});
test('two consecutive failures stop before third task', () => {
  const h = harness('failed', 3); const result = h.run();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(h.state().prompts.length, 2); assert.match(summary(result), /предохранитель: 2/);
});
test('unchanged executor stops with no progress', () => {
  const h = harness('red'); set(h, { noProgress: true }); const result = h.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(h.state().prompts.length, 2); assert.match(summary(result), /#1: нет прогресса/);
});
test('token budget finishes current task including reviewer and comments existing PR', () => {
  const h = harness('done', 2, true);
  const path = join(h.repo, 'tools/ralph/ralph.config.json');
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), maxTokens: 1 }));
  h.git('add', '.'); h.git('commit', '-m', 'Token budget'); h.git('push', 'origin', 'main');
  set(h, { pr: 'existing' });
  const result = h.run(); assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(h.state().closed, [1]); assert.match(summary(result), /Причина остановки: maxTokens/);
  assert.match(summary(result), /вход 20, кэш 4, выход 6/);
  assert.ok(h.state().calls.some((call: { args: string[] }) => call.args[0] === 'pr' && call.args[1] === 'comment'));
});
test('review comment failure is logged and does not fail task', () => {
  const h = harness('done', 1, true); set(h, { commentFailure: true });
  const result = h.run(); assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(h.state().closed, [1]); assert.match(result.stdout, /Review comment failed/);
});
