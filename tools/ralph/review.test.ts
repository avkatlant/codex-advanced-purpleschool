import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { renderFixPrompt } from './agent.ts';
import { parseReview, renderReviewPrompt, reviewArgs, verdict, type ReviewReport } from './review.ts';

const finding = { priority: 1, title: 'Bug', body: 'Breaks saving', file: 'save.ts', line: 12 };
const empty: ReviewReport = { summary: '', criteria: [], findings: [] };

test('verdict is computed from priorities and criteria, not summary', () => {
  assert.deepEqual(verdict({ ...empty, summary: 'approve', findings: [finding] }, [0, 1]), { blocking: true, nonBlocking: [] });
  const minor = [2, 3].map(priority => ({ ...finding, priority }));
  assert.deepEqual(verdict({ ...empty, findings: minor }, [0, 1]), { blocking: false, nonBlocking: minor });
  assert.equal(verdict({ ...empty, criteria: [{ criterion: 'Saved', met: false, evidence: 'Missing behavior' }] }, []).blocking, true);
  assert.deepEqual(verdict(empty, [0, 1]), { blocking: false, nonBlocking: [] });
  assert.equal(verdict({ ...empty, findings: minor }, [2]).blocking, true);
  assert.deepEqual(verdict({ ...empty, findings: [finding] }, []), { blocking: false, nonBlocking: [finding] });
});

test('review parser enforces required fields and types at every level', () => {
  assert.deepEqual(parseReview(JSON.stringify(empty)), empty);
  const good = { ...empty, criteria: [{ criterion: 'Saved', met: true, evidence: 'save.test.ts' }], findings: [finding] };
  assert.deepEqual(parseReview(JSON.stringify(good)), good);
  for (const bad of [null, [], {}, { ...empty, extra: true }, { ...empty, summary: 1 },
    { ...empty, criteria: null }, { ...empty, findings: {} },
    ...[null, {}, { ...good.criteria[0], extra: 1 }, { ...good.criteria[0], met: 'true' },
      { criterion: 'Saved', met: true }].map(item => ({ ...empty, criteria: [item] })),
    ...[null, {}, { ...finding, extra: 1 }, { ...finding, priority: -1 }, { ...finding, priority: 4 },
      { ...finding, priority: '1' }, { ...finding, priority: 1.5 }, { ...finding, line: 1.5 },
      { ...finding, title: false }, { ...finding, body: null }, { ...finding, file: [] }]
      .map(item => ({ ...empty, findings: [item] })),
  ]) assert.throws(() => parseReview(JSON.stringify(bad)));
  assert.throws(() => parseReview('not JSON'));
});

test('review schema forbids extra fields and requires every property', () => {
  const schema = JSON.parse(readFileSync('tools/ralph/review.schema.json', 'utf8'));
  for (const object of [schema, schema.properties.criteria.items, schema.properties.findings.items]) {
    assert.equal(object.additionalProperties, false);
    assert.deepEqual([...object.required].sort(), Object.keys(object.properties).sort());
  }
  assert.deepEqual(schema.properties.findings.items.properties.priority.enum, [0, 1, 2, 3]);
});

test('reviewer command is fresh, ephemeral and read-only without execution caches', () => {
  assert.deepEqual(reviewArgs('review.schema.json', 'review-1.json'), [
    'codex', 'exec', '--sandbox', 'read-only', '--ephemeral', '--json', '--output-schema', 'review.schema.json', '-o', 'review-1.json', '-',
  ]);
  const args = reviewArgs('schema', 'report');
  for (const forbidden of ['review', 'resume', '--add-dir']) assert.equal(args.includes(forbidden), false);
});

test('review and fix templates carry task, diff and previous findings without recursive substitution', () => {
  const template = readFileSync('tools/ralph/ralph-review.md', 'utf8');
  const task = { number: 42, title: 'Save a link', body: 'Full task {{previous}} $&', labels: [] };
  const prompt = renderReviewPrompt(template, task, '/repo/review-1.diff', { ...empty, findings: [finding] });
  assert.match(prompt, /задачи #42: Save a link/);
  assert.match(prompt, /Full task \{\{previous\}\} \$&/);
  assert.match(prompt, /\/repo\/review-1.diff/);
  assert.match(prompt, /Breaks saving/);
  const fix = renderFixPrompt(readFileSync('tools/ralph/ralph-fix.md', 'utf8'), 42, '', 'P1 save.ts:12: fix saving');
  assert.match(fix, /задачи #42/);
  assert.match(fix, /Замечания код-ревью/);
  assert.match(fix, /P1 save.ts:12: fix saving/);
  assert.doesNotMatch(fix, /\{\{(?:number|log|review)\}\}/);
});
