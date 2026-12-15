import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { harness } from './fixtures/harness.ts';

test('multiple fixes resume the same thread with isolated artifacts and only the latest 80 log lines', () => {
  const h = harness();
  writeFileSync(h.env.RALPH_TEST_STATE, JSON.stringify({ ...h.state(), failChecks: 4, checkLines: 100 }));
  const result = h.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const agents = h.state().calls.filter((call: { tool: string }) => call.tool === 'codex');
  assert.equal(agents.length, 3);
  for (const agent of agents.slice(1)) {
    assert.deepEqual(agent.args.slice(-3), ['resume', 'thread-1-1', '-']);
    const resumeIndex = agent.args.indexOf('resume');
    for (const flag of ['--sandbox', '--config', '--json', '--output-schema', '-o', '--add-dir']) {
      assert.ok(agent.args.indexOf(flag) < resumeIndex);
    }
    assert.equal(agent.agent, '1');
  }
  assert.match(h.state().prompts[1], /CHECK_LINE_2_99/);
  assert.doesNotMatch(h.state().prompts[1], /CHECK_LINE_2_0\b|CHECK_LINE_1_|AGENT_LOG/);
  assert.match(h.state().prompts[2], /CHECK_LINE_4_99/);
  assert.doesNotMatch(h.state().prompts[2], /CHECK_LINE_2_/);
  const runs = join(h.repo, '.ralph/runs');
  const directory = join(runs, readdirSync(runs)[0], 'issue-1');
  assert.equal(readdirSync(directory).length, 15);
  for (let attempt = 1; attempt <= 3; attempt++) {
    for (const name of [`prompt-${attempt}.md`, `events-${attempt}.jsonl`, `report-${attempt}.json`, `agent-${attempt}.log`, `check-${attempt}.log`]) {
      assert.ok(existsSync(join(directory, name)), name);
    }
    assert.match(readFileSync(join(directory, `agent-${attempt}.log`), 'utf8'), new RegExp(`AGENT_LOG_${attempt}`));
    assert.doesNotMatch(readFileSync(join(directory, `check-${attempt}.log`), 'utf8'), /AGENT_LOG/);
  }
  assert.deepEqual(h.state().closed, [1]);
});

