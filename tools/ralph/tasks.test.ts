import assert from 'node:assert/strict';
import test from 'node:test';
import { nextTask, parseDependencies, selectNextTask } from './tasks.ts';

test('dependencies are confined to their section, including nested headings', () => {
  const body = '# Task #99\n## Зависимости\n[#123](https://example.com/123), #45, #123\n### Details\n#67\n## Проверка\n#88';
  assert.deepEqual(parseDependencies(body), [123, 45, 67]);
});

test('no dependencies: нет, missing section, or empty section', () => {
  for (const body of ['## Зависимости\nнет', '## Зависимости\nНет.', '#123', '## Зависимости\n## Done']) {
    assert.deepEqual(parseDependencies(body), []);
  }
});

test('chooses the smallest ready issue, skips blocked and open dependencies', async () => {
  const viewed: number[] = [];
  const task = (number: number, body: string, labels: { name: string }[] = []) => ({ number, title: '', body, labels });
  const selected = await selectNextTask([
    task(9, '## Зависимости\n#100'), task(1, '', [{ name: 'blocked' }]),
    task(2, '## Зависимости\n#101'), task(5, '## Зависимости\n#100 #102'),
  ], async number => { viewed.push(number); return number !== 101; });
  assert.equal(selected?.number, 5);
  assert.deepEqual(viewed, [101, 100, 102]);
});

test('returns no task when none is ready and propagates dependency errors', async () => {
  const tasks = [{ number: 1, title: '', body: '## Зависимости\n#2', labels: [] }];
  assert.equal(await selectNextTask(tasks, async () => false), undefined);
  await assert.rejects(selectNextTask(tasks, async () => { throw new Error('gh failed'); }), /gh failed/);
});

test('blocked and failed outcomes skip stale issues and keep their dependents waiting', async () => {
  const tasks = [
    { number: 1, title: '', body: '', labels: [] },
    { number: 2, title: '', body: '## Зависимости\n#1', labels: [] },
    { number: 3, title: '', body: '', labels: [] },
  ];
  for (const status of ['blocked', 'failed'] as const) {
    const task = await nextTask({ cwd: 'unused' }, tasks, [{ number: 1, status, reason: '' }]);
    assert.equal(task?.number, 3);
  }
});

test('ralph-failed is skipped just like blocked', async () => {
  const tasks = [1, 2, 3].map(number => ({ number, title: '', body: '',
    labels: number < 3 ? [{ name: number === 1 ? 'ralph-failed' : 'blocked' }] : [] }));
  assert.equal((await selectNextTask(tasks, async () => false))?.number, 3);
});
