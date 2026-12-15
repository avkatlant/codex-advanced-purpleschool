import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { harness } from './fixtures/harness.ts';

test('an empty done result exhausts fix attempts', () => {
  const h = harness('nochange');
  const result = h.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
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
  assert.match(h.state().pr, /Blocked:\n- #1/);
});

for (const mode of ['failed', 'invalid', 'red']) {
  test(`${mode} preserves work with the appropriate outcome`, () => {
    const h = harness(mode);
    const result = h.run();
    const error = mode === 'invalid';
    assert.equal(result.status, error ? 1 : 0, result.stdout + result.stderr);
    assert.equal(h.git('branch', '--show-current'), error ? 'issue-1' : 'ralph/phase-2');
    assert.equal(Boolean(h.git('status', '--porcelain')), error);
    if (!error) assert.match(h.git('stash', 'list'), /ralph failed #1/);
    assert.deepEqual(h.state().closed, []);
    assert.equal(h.state().pr, undefined);
    assert.equal(h.state().prompts.length, mode === 'red' ? 4 : 1);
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
  assert.match(h.state().pr, /Причина остановки: лимит итераций/);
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

