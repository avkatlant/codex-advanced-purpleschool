import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyUsage, parseUsage, renderSummary, stopReasons } from './summary.ts';
import { budgetStop, consecutiveFailures, noProgress } from './run-state.ts';
import { loadConfig } from './config.ts';

test('usage sums completed turns, tolerates missing events and malformed lines', () => {
  const line = JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 4, output_tokens: 2 } });
  assert.deepEqual(parseUsage(`${line}\nbroken\n${line}`), { input: 20, cached: 8, output: 4 });
  assert.deepEqual(parseUsage(''), emptyUsage());
  assert.deepEqual(parseUsage('{"type":"thread.started"}\nnull\n{}'), emptyUsage());
});
test('fuse counts failures, resets on success and ignores blocked', () => {
  const count = (statuses: ('done' | 'failed' | 'blocked')[]) => statuses.reduce(consecutiveFailures, 0);
  assert.equal(count(['failed', 'done', 'failed']), 1);
  assert.equal(count(['failed', 'failed']), 2);
  assert.equal(count(['failed', 'blocked']), 1);
  assert.equal(count(['blocked', 'blocked']), 0);
});
test('no progress requires a previous identical hash', () => {
  assert.equal(noProgress(undefined, 'a'), false);
  assert.equal(noProgress('a', 'a'), true);
  assert.equal(noProgress('a', 'b'), false);
});
test('summary renders every stop reason and empty or populated lists', () => {
  for (const reason of Object.values(stopReasons)) {
    const state = { phase: 'phase-2', started: 0, outcomes: [], checkReturns: 2, reviewReturns: 1, reason };
    const empty = renderSummary(state, emptyUsage(), 60000);
    assert.ok(empty.includes(reason)); assert.match(empty, /Blocked:\n- Нет/);
    const full = renderSummary({ ...state, outcomes: [
      { number: 1, status: 'done', reason: 'ok' }, { number: 2, status: 'failed', reason: 'no\nprogress' },
      { number: 3, status: 'blocked', reason: 'human' },
    ] }, { input: 10, cached: 5, output: 3 }, 60000);
    assert.match(full, /#2: no progress/); assert.match(full, /бюджет 13/);
  }
});
test('budgets are optional and cached tokens do not consume the budget', () => {
  const config = loadConfig('tools/ralph/ralph.config.json');
  assert.equal(budgetStop(config, 0, emptyUsage(), 100000000), undefined);
  assert.equal(budgetStop({ ...config, maxMinutes: 1 }, 0, emptyUsage(), 60000), 'maxMinutes');
  assert.equal(budgetStop({ ...config, maxTokens: 10 }, 0, { input: 5, cached: 100, output: 4 }), undefined);
  assert.equal(budgetStop({ ...config, maxTokens: 10 }, 0, { input: 5, cached: 100, output: 5 }), 'maxTokens');
});
