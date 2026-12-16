import { log, mustRun, retryNetwork, type Context } from './exec.ts';
import type { Outcome } from './summary.ts';

export type Task = { number: number; title: string; body: string; labels: { name: string }[] };

export function parseDependencies(body: string): number[] {
  const lines = body.split(/\r?\n/);
  const start = lines.findIndex(line => /^##\s+Зависимости\s*#*\s*$/iu.test(line));
  if (start < 0) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex(line => /^#{1,2}\s/.test(line));
  const section = (end < 0 ? rest : rest.slice(0, end)).join('\n');
  return [...new Set([...section.matchAll(/#([1-9]\d*)\b/g)].map(match => Number(match[1])))];
}

export async function selectNextTask(tasks: Task[], isClosed: (number: number) => Promise<boolean>): Promise<Task | undefined> {
  const states = new Map<number, boolean>();
  for (const task of [...tasks].sort((a, b) => a.number - b.number)) {
    if (task.labels.some(label => ['blocked', 'ralph-failed'].includes(label.name))) continue;
    let ready = true;
    for (const number of parseDependencies(task.body)) {
      if (!states.has(number)) states.set(number, await isClosed(number));
      if (!states.get(number)) ready = false;
    }
    if (ready) return task;
  }
}

export async function listTasks(context: Context, label: string): Promise<Task[]> {
  return JSON.parse(await mustRun(context, [
    'gh', 'issue', 'list', '--label', label, '--state', 'open', '--limit', '10000',
    '--json', 'number,title,body,labels',
  ]));
}

export async function nextTask(context: Context, tasks: Task[], outcomes: readonly Outcome[] = []): Promise<Task | undefined> {
  const processed = new Map(outcomes.map(outcome => [outcome.number, outcome.status]));
  const candidates = tasks.filter(task => {
    const status = processed.get(task.number);
    if (status) log(context, `Skipping #${task.number}: already processed in this run (${status})`);
    return !status;
  });
  return selectNextTask(candidates, async number => {
    const status = processed.get(number);
    if (status) {
      log(context, `Dependency #${number}: ${status} in this run`);
      return status === 'done';
    }
    const { state } = JSON.parse(await mustRun(context, ['gh', 'issue', 'view', String(number), '--json', 'state']));
    if (state !== 'OPEN' && state !== 'CLOSED') throw new Error(`Unknown state of #${number}: ${state}`);
    return state === 'CLOSED';
  });
}

function hasComment(comments: { body: string }[], body: string): boolean {
  return comments.some(comment => comment.body.replaceAll('\r\n', '\n').trim() === body.trim());
}

export async function postComment(context: Context, kind: 'issue' | 'pr', id: string, body: string, stdin = false): Promise<void> {
  await retryNetwork(context, async retry => {
    if (retry) {
      const current = JSON.parse(await mustRun(context, ['gh', kind, 'view', id, '--json', 'comments'], { once: true }));
      if (hasComment(current.comments, body)) return;
    }
    const args = stdin ? ['--body-file', '-'] : ['--body', body];
    await mustRun(context, ['gh', kind, 'comment', id, ...args], stdin ? { input: body } : {});
  });
}

export async function commentTask(context: Context, number: number, summary: string): Promise<void> {
  await postComment(context, 'issue', String(number), summary);
}

export async function blockTask(context: Context, task: Task, summary: string): Promise<void> {
  const labels: { name: string }[] = JSON.parse(await mustRun(context, ['gh', 'label', 'list', '--limit', '10000', '--json', 'name']));
  if (!labels.some(label => ['blocked', 'ralph-failed'].includes(label.name))) {
    await mustRun(context, ['gh', 'label', 'create', 'blocked']);
  }
  await mustRun(context, ['gh', 'issue', 'edit', String(task.number), '--add-label', 'blocked']);
  await commentTask(context, task.number, summary);
}

export async function closeTask(context: Context, number: number, summary: string, recovering: boolean): Promise<void> {
  const id = String(number);
  await retryNetwork(context, async retry => {
    let comment = true;
    if (retry || recovering) {
      const current = JSON.parse(await mustRun(context, ['gh', 'issue', 'view', id, '--json', 'state,comments'], { once: true }));
      if (current.state === 'CLOSED') return;
      if (current.state !== 'OPEN') throw new Error(`Unknown state of #${number}`);
      comment = !hasComment(current.comments, summary);
    }
    await mustRun(context, ['gh', 'issue', 'close', id, ...(comment ? ['--comment', summary] : [])]);
  });
}

export async function markFailed(context: Context, task: Task, reason: string, details: string, sha?: string): Promise<void> {
  const labels = JSON.parse(await mustRun(context, ['gh', 'label', 'list', '--limit', '10000', '--json', 'name']));
  if (!labels.some((label: { name: string }) => label.name === 'ralph-failed')) {
    await mustRun(context, ['gh', 'label', 'create', 'ralph-failed']);
  }
  await mustRun(context, ['gh', 'issue', 'edit', String(task.number), '--add-label', 'ralph-failed']);
  await commentTask(context, task.number, `Ralph: ${reason}\n\n${details}\n\n`
    + (sha ? `Восстановление на ветке issue-${task.number}: git stash apply ${sha}` : 'Изменений для stash нет.'));
}
