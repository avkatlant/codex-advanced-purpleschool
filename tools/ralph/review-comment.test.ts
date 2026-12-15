import assert from 'node:assert/strict';
import test from 'node:test';
import { renderReviewComment, type ReviewReport } from './review.ts';
const finding = { priority: 1, file: 'a.ts', line: 2, title: 'Bug', body: 'Fix it' };
const report: ReviewReport = { summary: 'Review', criteria: [], findings: [] };
test('approve without findings', () => {
  const text = renderReviewComment(report, 1, { blocking: false });
  assert.match(text, /раунд 1: approve/); assert.match(text, /принято, вливается/);
});
test('changes includes unmet criteria, evidence and sorted findings', () => {
  const text = renderReviewComment({ ...report, criteria: [{ criterion: 'works', met: false, evidence: 'fails\non save' }],
    findings: [{ ...finding, priority: 3 }, finding] }, 2, { blocking: true });
  assert.match(text, /✗ works — fails on save/); assert.match(text, /P1: "a.ts:2" — Bug/);
  assert.ok(text.indexOf('P1:') < text.indexOf('P3:')); assert.match(text, /возвращено исполнителю/);
});
test('previous findings are partially resolved', () => {
  const text = renderReviewComment({ ...report, findings: [finding] }, 3, { blocking: true,
    previous: { ...report, findings: [finding, { ...finding, title: 'Other' }] } });
  assert.match(text, /Осталось:.*Bug/); assert.match(text, /Больше не обнаружено:.*Other/);
});
