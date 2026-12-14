import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { harness } from './fixtures/harness.ts';

for (const mode of ['done', 'ours', 'unresolved', 'blocked', 'failed', 'red']) {
  test(`conflicting phase merge: ${mode}`, () => {
    const h = harness(mode);
    h.git('switch', '-c', 'issue-1');
    writeFileSync(join(h.repo, 'conflict.txt'), 'issue work\n');
    h.git('add', '.'); h.git('commit', '-m', 'Issue work');
    const issue = h.git('rev-parse', 'HEAD');
    h.git('switch', '-c', 'ralph/phase-2', 'main');
    writeFileSync(join(h.repo, 'conflict.txt'), 'phase work\n');
    h.git('add', '.'); h.git('commit', '-m', 'Phase work');
    h.git('push', 'origin', 'ralph/phase-2');
    const phase = h.git('rev-parse', 'HEAD');
    const success = ['done', 'ours'].includes(mode);
    const result = h.run();
    assert.equal(result.status, success ? 0 : 1, result.stdout + result.stderr);
    assert.match(h.state().prompts[0], /Разреши конфликты.*#1/);
    assert.match(h.state().prompts[0], /conflict.txt/);
    assert.match(h.state().prompts[0], /Full body/);
    if (success) {
      h.git('merge-base', '--is-ancestor', issue, 'HEAD');
      h.git('merge-base', '--is-ancestor', phase, 'HEAD');
      assert.equal(h.git('show', 'HEAD:conflict.txt'), mode === 'ours' ? 'issue work' : 'issue work\nphase work');
      assert.equal(h.git('status', '--porcelain'), '');
      assert.equal(h.state().checks, 4);
      assert.deepEqual(h.state().closed, [1]);
    } else {
      assert.equal(h.state().prompts.length, 1);
      assert.equal(h.git('rev-parse', 'HEAD'), issue);
      assert.equal(h.git('rev-parse', 'MERGE_HEAD'), phase);
      assert.equal(h.git('rev-parse', 'origin/ralph/phase-2'), phase);
      assert.deepEqual(h.state().closed, []);
      assert.equal(h.state().pr, undefined);
      assert.equal(h.state().checks, mode === 'red' ? 2 : 0);
    }
  });
}

test('dry-run reads task and prints plan without filesystem or Git changes', () => {
  const h = harness();
  const before = h.git('show-ref');
  const result = h.run('--dry-run');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Выбрана задача #1/);
  assert.match(result.stdout, /codex.*workspace-write/);
  assert.match(result.stdout, /sandbox_workspace_write.network_access=true/);
  assert.match(result.stdout, /GOMODCACHE/);
  assert.equal(h.git('show-ref'), before);
  assert.equal(h.git('status', '--porcelain'), '');
  assert.equal(existsSync(join(h.repo, '.ralph')), false);
  assert.deepEqual(h.state().calls.map((call: { tool: string }) => call.tool), ['gh']);
});

test('done is independently checked, committed, merged, pushed and closed before PR', () => {
  const h = harness();
  const result = h.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(h.git('branch', '--show-current'), 'ralph/phase-2');
  assert.equal(h.git('status', '--porcelain'), '');
  assert.equal(h.git('rev-parse', 'HEAD'), h.git('rev-parse', 'origin/ralph/phase-2'));
  assert.deepEqual(h.state().closed, [1]);
  assert.match(h.state().pr, /Завершённые задачи:\n- #1/);
  const agent = h.state().calls.find((call: { tool: string }) => call.tool === 'codex');
  assert.equal(agent.agent, '1');
  assert.equal(agent.args[agent.args.indexOf('--sandbox') + 1], 'workspace-write');
  assert.equal(agent.args[agent.args.indexOf('--config') + 1], 'sandbox_workspace_write.network_access=true');
  assert.deepEqual(agent.args.flatMap((arg: string, index: number) => arg === '--add-dir' ? [agent.args[index + 1]] : []),
    [h.env.RALPH_TEST_CACHE, h.env.RALPH_TEST_MODCACHE]);
  assert.ok(h.state().calls.some((call: { tool: string; args: string[] }) =>
    call.tool === 'go' && call.args.join(' ') === 'env GOCACHE GOMODCACHE'));
  assert.match(h.state().prompts[0], /Сеть разрешена для загрузки зависимостей/);
  assert.doesNotMatch(h.state().prompts[0], /нет сети/);
  assert.match(h.state().prompts[0], /Full body/);
  const runs = join(h.repo, '.ralph/runs');
  const run = join(runs, readdirSync(runs)[0]);
  assert.deepEqual(readdirSync(join(run, 'issue-1')).sort(), ['check.log', 'events.jsonl', 'prompt.md', 'report.json']);
  const log = readFileSync(join(run, 'run.log'), 'utf8');
  assert.match(log, /"codex".*exit=0 duration_ms=\d+/);
  assert.ok(log.indexOf('"make" "test"') < log.indexOf('"git" "commit"'));
});

test('one retry receives external failure details and preserves the first attempt', () => {
  const h = harness('retry');
  const result = h.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(h.state().prompts.length, 2);
  assert.match(h.state().prompts[1], /EXTERNAL_CHECK_FAILURE/);
  const runs = join(h.repo, '.ralph/runs');
  assert.ok(existsSync(join(runs, readdirSync(runs)[0], 'issue-1/attempt-1/check.log')));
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

test('an empty done result fails independent checks twice', () => {
  const h = harness('nochange');
  const result = h.run();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(h.state().prompts.length, 2);
  assert.match(h.state().prompts[1], /working tree has no changes/);
  assert.deepEqual(h.state().closed, []);
});

test('blocked changes are stashed and next task does not inherit them', () => {
  const h = harness('blocked', 2);
  const result = h.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(h.state().closed, [2]);
  assert.match(h.git('stash', 'list'), /ralph blocked issue-1/);
  assert.deepEqual(h.state().labels, [{ name: 'blocked' }]);
  assert.equal(existsSync(join(h.repo, 'result-1.txt')), false);
  assert.ok(existsSync(join(h.repo, 'result-2.txt')));
  assert.match(h.state().pr, /Оставшиеся открытые задачи:\n- #1/);
});

for (const mode of ['failed', 'invalid', 'red']) {
  test(`${mode} stops on issue branch, preserves changes and does not close or publish PR`, () => {
    const h = harness(mode);
    const result = h.run();
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(h.git('branch', '--show-current'), 'issue-1');
    assert.ok(h.git('status', '--porcelain'));
    assert.deepEqual(h.state().closed, []);
    assert.equal(h.state().pr, undefined);
    assert.equal(h.state().prompts.length, mode === 'red' ? 2 : 1);
    assert.ok(h.state().calls.some((call: { args: string[] }) => call.args[1] === 'comment'));
  });
}

test('dirty working tree stops before GitHub or branch creation', () => {
  const h = harness();
  writeFileSync(join(h.repo, 'user.txt'), 'preserve me');
  const result = h.run();
  assert.equal(result.status, 1);
  assert.equal(h.git('branch', '--show-current'), 'main');
  assert.deepEqual(h.state().calls, []);
  assert.equal(readFileSync(join(h.repo, 'user.txt'), 'utf8'), 'preserve me');
});

test('iteration limit leaves the phase branch without creating a premature PR', () => {
  const h = harness('done', 2);
  const result = h.run('--max-iterations', '1');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(h.state().closed, [1]);
  assert.equal(h.state().pr, undefined);
});

test('invalid iteration limit is rejected before reading GitHub', () => {
  const h = harness();
  for (const limit of ['', '0', '-1', '1.5', '9007199254740992']) {
    assert.equal(h.run('--max-iterations', limit).status, 1);
  }
  assert.deepEqual(h.state().calls, []);
});

test('blocking preserves an existing label without recreating it', () => {
  const h = harness('blocked');
  const state = h.state();
  state.labels = [{ name: 'blocked', color: 'abcdef', description: 'Existing label' }];
  writeFileSync(h.env.RALPH_TEST_STATE, JSON.stringify(state));
  const result = h.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(h.state().labels, state.labels);
  assert.equal(h.state().calls.some((call: { args: string[] }) => call.args[0] === 'label' && call.args[1] === 'create'), false);
});
