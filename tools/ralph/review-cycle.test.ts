import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { harness } from './fixtures/harness.ts';

const finding = { priority: 1, title: 'Save bug', body: 'Handle network failures', file: 'save.ts', line: 12 };
const changes = { summary: 'Changes required', criteria: [{ criterion: 'Saves reliably', met: false, evidence: 'No network failure coverage' }], findings: [finding] };
const approve = { summary: 'Approved', criteria: [], findings: [{ ...finding, priority: 2, title: 'Minor issue' }] };

test('green checks lead to fresh review; blocking feedback resumes executor and reruns checks and review', () => {
  const h = harness('done', 1, true);
  writeFileSync(h.env.RALPH_TEST_STATE, JSON.stringify({ ...h.state(), reviews: [changes, approve] }));
  const result = h.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const state = h.state();
  assert.deepEqual(state.calls.filter((call: { tool: string }) => call.tool === 'make')
    .map((call: { args: string[] }) => call.args.join(' ')), [
    'check RALPH_AGENT=1', 'test-deadlines', 'check RALPH_AGENT=1', 'test-deadlines', 'check', 'test',
  ]);
  const agents = state.calls.filter((call: { tool: string }) => call.tool === 'codex');
  assert.deepEqual(agents.map((call: { args: string[] }) => call.args.includes('read-only')), [false, true, false, true]);
  assert.deepEqual(agents[2].args.slice(-3), ['resume', 'thread-1-1', '-']);
  for (const reviewer of [agents[1], agents[3]]) {
    assert.ok(reviewer.args.includes('--ephemeral'));
    assert.equal(reviewer.args.includes('resume'), false);
    assert.equal(reviewer.args.includes('--add-dir'), false);
  }
  assert.match(state.prompts[1], /Saves reliably.*No network failure coverage/s);
  assert.match(state.prompts[1], /P1: Save bug \(save.ts:12\)/);
  assert.match(state.reviewPrompts[0], /Full body/);
  assert.match(state.reviewPrompts[1], /Handle network failures/);
  const close = state.calls.find((call: { args: string[] }) => call.args[0] === 'issue' && call.args[1] === 'close');
  assert.match(close.args.at(-1), /замечания ревью — выше/);
  assert.match(state.comments[1], /P2:.*Minor issue/);
  assert.doesNotMatch(close.args.at(-1), /P1: Save bug/);
  const runs = join(h.repo, '.ralph/runs');
  const run = join(runs, readdirSync(runs)[0]);
  for (const round of [1, 2]) {
    const diff = readFileSync(join(run, `issue-1/review-${round}.diff`), 'utf8');
    assert.match(diff, /diff --git a\/result-1.txt b\/result-1.txt/);
    JSON.parse(readFileSync(join(run, `issue-1/review-${round}.json`), 'utf8'));
  }
  assert.match(readFileSync(join(run, 'run.log'), 'utf8'), /Review 1: P0=0 P1=1.*changes/);
  assert.match(readFileSync(join(run, 'run.log'), 'utf8'), /Review 2: .*approve/);
  assert.deepEqual(state.closed, [1]);
  assert.equal(h.git('status', '--porcelain'), '');
});

test('failed final checks return their log to the agent and require another approval', () => {
  const h = harness('done', 1, true);
  writeFileSync(h.env.RALPH_TEST_STATE, JSON.stringify({ ...h.state(), failCheckAt: 3 }));
  const result = h.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const state = h.state();
  assert.match(state.prompts[1], /EXTERNAL_CHECK_FAILURE/);
  assert.equal(state.reviewPrompts.length, 2);
  assert.equal(state.checks, 8);
  assert.deepEqual(state.closed, [1]);
});

test('checks and review share the fix budget and cannot commit after exhaustion', () => {
  const h = harness('done', 1, true);
  writeFileSync(h.env.RALPH_TEST_STATE, JSON.stringify({ ...h.state(), failChecks: 2, reviews: Array(5).fill(changes) }));
  const result = h.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(h.state().prompts.length, 6);
  assert.equal(h.state().reviewPrompts.length, 5);
  assert.equal(h.state().checks, 12);
  assert.equal(h.git('branch', '--show-current'), 'ralph/phase-2');
  assert.equal(h.git('rev-parse', 'HEAD'), h.git('rev-parse', 'origin/ralph/phase-2'));
  assert.deepEqual(h.state().closed, []);
  assert.equal(h.state().pr, undefined);
  const comment = h.state().calls.filter((call: { args: string[] }) => call.args[1] === 'comment').at(-1);
  assert.match(comment.args.at(-1), /исчерпан лимит возвратов на исправление \(5\).*Saves reliably.*save.ts:12/s);
});

test('formatting hook forces another check and review of its final contents', () => {
  const h = harness('done', 1, true);
  const hook = join(h.repo, '.git/hooks/pre-commit');
  writeFileSync(hook, '#!/bin/sh\nif [ ! -f "$RALPH_TEST_STATE.hook" ]; then\n touch "$RALPH_TEST_STATE.hook"\n echo formatted > hook-result.txt\n git add hook-result.txt\nfi\n', { mode: 0o755 });
  const result = h.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(h.state().reviewPrompts.length, 2);
  assert.equal(h.state().checks, 8);
  const runs = join(h.repo, '.ralph/runs');
  const run = join(runs, readdirSync(runs)[0]);
  assert.match(readFileSync(join(run, 'issue-1/review-2.diff'), 'utf8'), /hook-result.txt/);
});
