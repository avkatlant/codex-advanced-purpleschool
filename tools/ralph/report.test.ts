import assert from 'node:assert/strict';
import test from 'node:test';
import { parseReport, reportSchema } from './report.ts';

test('accepts each supported status', () => {
  for (const status of ['done', 'blocked', 'failed']) {
    const report = { status, summary: 'Result', commit_message: 'feat: result' };
    assert.deepEqual(parseReport(JSON.stringify(report)), report);
  }
  assert.equal(reportSchema.additionalProperties, false);
  assert.deepEqual(reportSchema.required, ['status', 'summary', 'commit_message']);
});

test('rejects malformed JSON, missing/extra fields, invalid types and status', () => {
  const valid = { status: 'done', summary: 'Result', commit_message: 'feat: result' };
  for (const value of [null, [], {}, { ...valid, status: 'ok' }, { ...valid, summary: 7 },
    { status: 'done', summary: '' }, { ...valid, extra: true }, { ...valid, commit_message: null }]) {
    assert.throws(() => parseReport(JSON.stringify(value)));
  }
  assert.throws(() => parseReport('not json'));
});
