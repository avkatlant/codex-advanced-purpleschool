import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { loadConfig } from './config.ts';

test('review configuration defaults off and validates booleans and priorities', () => {
  mkdirSync('tmp/ralph-tests', { recursive: true });
  const path = join(mkdtempSync('tmp/ralph-tests/config-'), 'config.json');
  const { review: _, ...base } = JSON.parse(readFileSync('tools/ralph/ralph.config.json', 'utf8'));
  writeFileSync(path, JSON.stringify(base));
  assert.equal(loadConfig(path).review.enabled, false);
  for (const review of [{ enabled: false, blockingPriorities: [0, 1] }, { enabled: true, blockingPriorities: [] },
    { enabled: true, blockingPriorities: [2, 3] }]) {
    writeFileSync(path, JSON.stringify({ ...base, review }));
    assert.deepEqual(loadConfig(path).review, review);
  }
  for (const review of [null, [], {}, { enabled: 'true', blockingPriorities: [0, 1] }, { enabled: true },
    ...[null, [4], [-1], [1.5], ['1']].map(blockingPriorities => ({ enabled: true, blockingPriorities })),
  ]) {
    writeFileSync(path, JSON.stringify({ ...base, review }));
    assert.throws(() => loadConfig(path), /Invalid Ralph review config/);
  }
});
