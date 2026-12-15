import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { codexArgs, readThreadId, renderFixPrompt } from './agent.ts';

for (const threadId of [undefined, 'thread-123']) {
  test(`Codex arguments: ${threadId ? 'resume' : 'first launch'}`, () => {
    const args = codexArgs({ schema: 'schema.json', report: 'report-2.json', cache: ['/go cache', '/modules'], threadId });
    assert.deepEqual(args, [
      'codex', 'exec', '--sandbox', 'workspace-write', '--config', 'sandbox_workspace_write.network_access=true',
      '--json', '--output-schema', 'schema.json', '-o', 'report-2.json',
      '--add-dir', '/go cache', '--add-dir', '/modules', ...(threadId ? ['resume', threadId] : []), '-',
    ]);
    assert.equal(args.includes('--ephemeral'), false);
  });
}

test('reads the first thread.started event and tolerates unrelated or malformed lines', () => {
  mkdirSync('tmp/ralph-tests', { recursive: true });
  const file = join(mkdtempSync('tmp/ralph-tests/events-'), 'events.jsonl');
  for (const [source, expected] of [
    ['', undefined],
    ['{"type":"turn.completed"}', undefined],
    ['bad JSON\nnull\n{"type":"thread.started","thread_id":"first"}\n{"type":"thread.started","thread_id":"second"}', 'first'],
    ['{"type":"thread.started"}', undefined],
    ['{"type":"thread.started","thread_id":12}', undefined],
    ['{"type":"thread.started","thread_id":"  "}', undefined],
  ]) {
    writeFileSync(file, source!);
    assert.equal(readThreadId(file), expected);
  }
});

test('fix prompt substitutes the number and log without interpreting log contents', () => {
  assert.equal(renderFixPrompt('задачи #{{number}}\n{{log}}', 7, '$& {{number}}\nerror'), 'задачи #7\n$& {{number}}\nerror');
});
