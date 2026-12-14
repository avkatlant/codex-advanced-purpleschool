import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { harness } from './fixtures/harness.ts';

for (const missingId of [false, true]) {
  test(`${missingId ? 'missing thread ID' : 'resume failure'} uses one fresh fallback, then resumes its new thread`, () => {
    const h = harness();
    writeFileSync(h.env.RALPH_TEST_STATE, JSON.stringify({ ...h.state(), failChecks: 4,
      ...(missingId ? { omitFirstThreadId: true } : { resumeFailures: 1 }),
    }));
    const result = h.run();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const agents = h.state().calls.filter((call: { tool: string }) => call.tool === 'codex');
    assert.deepEqual(agents.map((call: { args: string[] }) => call.args.includes('resume')),
      missingId ? [false, false, true] : [false, true, false, true]);
    const fallbackIndex = missingId ? 1 : 2;
    assert.match(h.state().prompts[fallbackIndex], /Full body/);
    assert.match(h.state().prompts[fallbackIndex], /EXTERNAL_CHECK_FAILURE/);
    assert.deepEqual(agents.at(-1).args.slice(-3), ['resume', `thread-1-${fallbackIndex + 1}`, '-']);
    const runs = join(h.repo, '.ralph/runs');
    const run = join(runs, readdirSync(runs)[0]);
    const log = readFileSync(join(run, 'run.log'), 'utf8');
    assert.match(log, /Starting one fresh-agent fallback/);
    assert.match(log, missingId ? /thread_id not found/ : /resume failed with exit=1/);
    if (!missingId) {
      assert.match(readFileSync(join(run, 'issue-1/agent-2.log'), 'utf8'), /RESUME_FAILURE/);
      assert.ok(existsSync(join(run, 'issue-1/events-2.jsonl')));
      assert.equal(existsSync(join(run, 'issue-1/check-2.log')), false);
      assert.ok(existsSync(join(run, 'issue-1/report-3.json')));
    }
    assert.deepEqual(h.state().closed, [1]);
  });
}

for (const missingId of [false, true]) {
  test(`fallback is never repeated when ${missingId ? 'thread IDs remain absent' : 'resume fails again'}`, () => {
    const h = harness();
    writeFileSync(h.env.RALPH_TEST_STATE, JSON.stringify({ ...h.state(), failChecks: 4,
      ...(missingId ? { omitThreadIds: true } : { resumeFailures: 2 }),
    }));
    const result = h.run();
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /fallback already used/);
    const agents = h.state().calls.filter((call: { tool: string }) => call.tool === 'codex');
    assert.equal(agents.filter((call: { args: string[] }) => !call.args.includes('resume')).length, 2);
    assert.equal(h.git('branch', '--show-current'), 'issue-1');
    assert.ok(h.git('status', '--porcelain'));
    assert.deepEqual(h.state().closed, []);
    assert.equal(h.state().pr, undefined);
  });
}

