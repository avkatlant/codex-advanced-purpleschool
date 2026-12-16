import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import test from 'node:test';
import { harness } from './fixtures/harness.ts';

for (const invalid of [false, true]) {
  for (const repeated of [false, true]) {
    test(`review ${invalid ? 'invalid JSON' : 'process error'} ${repeated ? 'stops after retry' : 'retries once then approves'}`, () => {
      const h = harness('done', 1, true);
      writeFileSync(h.env.RALPH_TEST_STATE, JSON.stringify({ ...h.state(),
        ...(invalid ? { reviews: repeated ? ['{}', '{}'] : ['not JSON'] } : { reviewFailures: repeated ? 2 : 1 }),
      }));
      const result = h.run();
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(h.state().reviewPrompts.length, 2);
      assert.equal(h.state().prompts.length, 1);
      assert.equal(h.state().checks, repeated ? 2 : 4);
      assert.deepEqual(h.state().closed, repeated ? [] : [1]);
      if (repeated) {
        assert.equal(h.git('branch', '--show-current'), 'ralph/phase-2');
        assert.equal(h.git('rev-parse', 'HEAD'), h.git('rev-parse', 'origin/ralph/phase-2'));
        assert.equal(h.state().pr, undefined);
      }
    });
  }
}

test('disabled review preserves the original cycle and dry-run omits reviewer', () => {
  const h = harness();
  const plan = h.run('--dry-run');
  assert.equal(plan.status, 0);
  assert.doesNotMatch(plan.stdout, /read-only|--ephemeral/);
  const result = h.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(h.state().reviewPrompts, undefined);
});

test('enabled dry-run shows the reviewer without starting it', () => {
  const h = harness('done', 1, true);
  const result = h.run('--dry-run');
  assert.equal(result.status, 0);
  assert.match(result.stdout, /"--sandbox" "read-only" "--ephemeral"/);
  assert.equal(h.state().reviewPrompts, undefined);
});

for (const mutation of ['tracked', 'untracked']) {
  test(`reviewer ${mutation} mutation stops publication`, () => {
    const h = harness('done', 1, true);
    writeFileSync(h.env.RALPH_TEST_STATE, JSON.stringify({ ...h.state(), mutateReview: mutation }));
    const result = h.run();
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.deepEqual(h.state().closed, []);
    assert.equal(h.git('rev-parse', 'HEAD'), h.git('rev-parse', 'origin/ralph/phase-2'));
  });
}
