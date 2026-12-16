import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { mergeIssue, pushPhase, startIssueBranch } from './git.ts';
import { harness } from './fixtures/harness.ts';

for (const remoteOnly of [false, true]) {
  test(`resumes ${remoteOnly ? 'remote' : 'local'} issue branch preserving its commits`, async () => {
    const h = harness();
    h.git('branch', 'ralph/phase-2');
    h.git('switch', '-c', 'issue-1');
    writeFileSync(join(h.repo, 'saved.txt'), 'saved work');
    h.git('add', 'saved.txt'); h.git('commit', '-m', 'Saved work');
    const saved = h.git('rev-parse', 'HEAD');
    if (remoteOnly) h.git('push', 'origin', 'issue-1');
    h.git('switch', 'ralph/phase-2');
    if (remoteOnly) h.git('branch', '-D', 'issue-1');
    await startIssueBranch({ cwd: h.repo }, 'ralph/phase-2', 1, async () => { throw new Error('Unresolved conflict'); });
    assert.equal(h.git('branch', '--show-current'), 'issue-1');
    assert.equal(h.git('rev-parse', 'HEAD'), saved);
  });
}

test('fast-forwards an existing issue branch to the phase', async () => {
  const h = harness();
  h.git('branch', 'issue-1');
  h.git('switch', '-c', 'ralph/phase-2');
  writeFileSync(join(h.repo, 'phase.txt'), 'phase work');
  h.git('add', 'phase.txt'); h.git('commit', '-m', 'Phase work');
  const phase = h.git('rev-parse', 'HEAD');
  await startIssueBranch({ cwd: h.repo }, 'ralph/phase-2', 1, async () => { throw new Error('Unresolved conflict'); });
  assert.equal(h.git('rev-parse', 'HEAD'), phase);
});

test('merges divergent phase and issue work preserving both histories', async () => {
  const h = harness();
  h.git('switch', '-c', 'issue-1');
  writeFileSync(join(h.repo, 'issue.txt'), 'issue work');
  h.git('add', 'issue.txt'); h.git('commit', '-m', 'Issue work');
  const saved = h.git('rev-parse', 'HEAD');
  h.git('switch', '-c', 'ralph/phase-2', 'main');
  writeFileSync(join(h.repo, 'phase.txt'), 'phase work');
  h.git('add', 'phase.txt'); h.git('commit', '-m', 'Phase work');
  const phase = h.git('rev-parse', 'HEAD');
  await startIssueBranch({ cwd: h.repo }, 'ralph/phase-2', 1, async () => { throw new Error('Unresolved conflict'); });
  h.git('merge-base', '--is-ancestor', saved, 'HEAD');
  h.git('merge-base', '--is-ancestor', phase, 'HEAD');
  assert.equal(h.git('show', 'HEAD:issue.txt'), 'issue work');
  assert.equal(h.git('show', 'HEAD:phase.txt'), 'phase work');
  assert.equal(h.git('status', '--porcelain'), '');
});

test('failed conflict resolver preserves both versions', async () => {
  const h = harness();
  h.git('switch', '-c', 'issue-1');
  writeFileSync(join(h.repo, 'conflict.txt'), 'issue work');
  h.git('add', 'conflict.txt'); h.git('commit', '-m', 'Issue work');
  const saved = h.git('rev-parse', 'HEAD');
  h.git('switch', '-c', 'ralph/phase-2', 'main');
  writeFileSync(join(h.repo, 'conflict.txt'), 'phase work');
  h.git('add', 'conflict.txt'); h.git('commit', '-m', 'Phase work');
  await assert.rejects(startIssueBranch({ cwd: h.repo }, 'ralph/phase-2', 1, async () => { throw new Error('Unresolved conflict'); }));
  assert.equal(h.git('rev-parse', 'HEAD'), saved);
  assert.match(h.git('status', '--porcelain'), /AA conflict.txt/);
  assert.equal(h.git('show', ':2:conflict.txt'), 'issue work');
  assert.equal(h.git('show', ':3:conflict.txt'), 'phase work');
  assert.equal(h.state().prompts.length, 0);
});

test('conflicts merging into the phase are resolved before push', async () => {
  const h = harness();
  h.git('switch', '-c', 'issue-1');
  writeFileSync(join(h.repo, 'conflict.txt'), 'issue work');
  h.git('add', '.'); h.git('commit', '-m', 'Issue work');
  const issue = h.git('rev-parse', 'HEAD');
  h.git('switch', '-c', 'ralph/phase-2', 'main');
  writeFileSync(join(h.repo, 'conflict.txt'), 'phase work');
  h.git('add', '.'); h.git('commit', '-m', 'Phase work');
  const phase = h.git('rev-parse', 'HEAD');
  let calls = 0;
  await mergeIssue({ cwd: h.repo }, 'ralph/phase-2', 1, async () => {
    calls++;
    assert.equal(h.git('rev-parse', 'MERGE_HEAD'), issue);
    writeFileSync(join(h.repo, 'conflict.txt'), 'both versions');
    h.git('add', '.'); h.git('commit', '--no-edit');
  });
  await pushPhase({ cwd: h.repo }, 'ralph/phase-2', h.git('rev-parse', 'HEAD'));
  assert.equal(calls, 1);
  h.git('merge-base', '--is-ancestor', issue, 'HEAD');
  h.git('merge-base', '--is-ancestor', phase, 'HEAD');
  assert.equal(h.git('rev-parse', 'origin/ralph/phase-2'), h.git('rev-parse', 'HEAD'));
  assert.match(h.git('log', '-1', '--format=%s'), /^Merge issue-1 into ralph\/phase-2$/);
});

test('merge errors without conflicts do not invoke the resolver', async () => {
  const h = harness();
  h.git('branch', 'issue-1');
  let calls = 0;
  await assert.rejects(startIssueBranch({ cwd: h.repo }, 'missing-phase', 1, async () => { calls++; }));
  assert.equal(calls, 0);
});

test('diff hash covers staged, unstaged, untracked and binary changes without changing index', async () => {
  const { diffHash } = await import('./git.ts');
  const h = harness(); const context = { cwd: h.repo };
  const clean = await diffHash(context);
  writeFileSync(join(h.repo, 'binary file'), Buffer.from([0, 1, 2]));
  const untracked = await diffHash(context); assert.notEqual(untracked, clean);
  assert.equal(await diffHash(context), untracked);
  h.git('add', 'binary file');
  const staged = await diffHash(context); assert.notEqual(staged, clean);
  writeFileSync(join(h.repo, 'binary file'), Buffer.from([0, 1, 3]));
  assert.notEqual(await diffHash(context), staged);
  assert.equal(h.git('show', ':binary file'), '\u0000\u0001\u0002');
});
