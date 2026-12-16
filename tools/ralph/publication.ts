import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { log, mustRun, type Context } from './exec.ts';
import { pushPhase } from './git.ts';
import { closeTask } from './tasks.ts';
import type { Outcome } from './summary.ts';

const pendingPath = (context: Context, phase: string) =>
  join(context.cwd, '.ralph', `pending-${encodeURIComponent(phase)}.json`);

async function originId(context: Context): Promise<string> {
  const url = await mustRun(context, ['git', 'remote', 'get-url', '--push', 'origin']);
  return createHash('sha256').update(url).digest('hex');
}

type Publication = { phase: string; sha: string; origin: string; number: number; summary: string };

async function finish(context: Context, pending: Publication, recovering: boolean): Promise<Outcome> {
  const { phase, number, sha, summary } = pending;
  let stage = 'push';
  try {
    await pushPhase(context, phase, sha, recovering);
    stage = 'issue close';
    await closeTask(context, number, summary, recovering);
    unlinkSync(pendingPath(context, phase));
    return { number, status: 'done', reason: summary };
  } catch (error) {
    if (error instanceof Error) error.message += `\n#${number} (${sha}): ${stage} не подтверждён. Повторите запуск фазы ${phase}.`;
    throw error;
  }
}

export async function publish(context: Context, phase: string, number: number, summary: string): Promise<Outcome> {
  const sha = await mustRun(context, ['git', 'rev-parse', 'HEAD']);
  const pending = { phase, sha, number, summary, origin: await originId(context) };
  const path = pendingPath(context, phase);
  writeFileSync(path + '.tmp', JSON.stringify(pending));
  renameSync(path + '.tmp', path);
  return finish(context, pending, false);
}

export async function recoverPublication(context: Context, phase: string): Promise<Outcome | undefined> {
  const path = pendingPath(context, phase);
  if (!existsSync(path)) return;
  const pending: Publication = JSON.parse(readFileSync(path, 'utf8'));
  const { number, sha, summary } = pending;
  if (pending.phase !== phase || !Number.isSafeInteger(number) || number < 1 || typeof summary !== 'string'
    || pending.origin !== await originId(context)
    || phase !== await mustRun(context, ['git', 'branch', '--show-current'])
    || sha !== await mustRun(context, ['git', 'rev-parse', 'HEAD'])) {
    throw new Error(`Не удалось подтвердить сохранённую публикацию: ${path}`);
  }
  log(context, `Восстановление публикации #${number} (${sha})`);
  return finish(context, pending, true);
}
