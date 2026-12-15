import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export type Usage = { input: number; cached: number; output: number };
export const emptyUsage = (): Usage => ({ input: 0, cached: 0, output: 0 });
export function parseUsage(source: string): Usage {
  const total = emptyUsage();
  for (const line of source.split(/\r?\n/)) {
    try {
      const event = JSON.parse(line);
      if (event?.type !== 'turn.completed') continue;
      for (const [key, field] of [['input', 'input_tokens'], ['cached', 'cached_input_tokens'], ['output', 'output_tokens']] as const) {
        const value = event.usage?.[field];
        if (Number.isSafeInteger(value) && value >= 0) total[key] += value;
      }
    } catch { /* Partial JSONL lines do not contain usable usage. */ }
  }
  return total;
}
export function collectUsage(directory: string): Usage {
  const total = emptyUsage();
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    const usage = entry.isDirectory() ? collectUsage(path)
      : entry.name.endsWith('.jsonl') ? parseUsage(readFileSync(path, 'utf8')) : emptyUsage();
    for (const key of ['input', 'cached', 'output'] as const) total[key] += usage[key];
  }
  return total;
}
export const stopReasons = {
  tasks: 'задачи кончились (нет подходящих задач)', iterations: 'лимит итераций',
  maxMinutes: 'maxMinutes', maxTokens: 'maxTokens', fuse: 'предохранитель',
  preflight: 'preflight: окружение или ветка фазы уже красные', error: 'ошибка раннера',
};
export type Outcome = { number: number; status: 'done' | 'blocked' | 'failed'; reason: string };
export type Summary = {
  phase: string; started: number; outcomes: Outcome[]; checkReturns: number; reviewReturns: number;
  reason: string; error?: string;
};
export function renderSummary(state: Summary, usage: Usage, ended = Date.now()): string {
  const list = (status: Outcome['status']) => state.outcomes.filter(item => item.status === status)
    .map(item => `- #${item.number}${status === 'done' ? '' : ': ' + item.reason.replace(/\s+/g, ' ')}`).join('\n') || '- Нет';
  return `# Ralph: ${state.phase}\n\n`
    + `Начало: ${new Date(state.started).toISOString()}\nОкончание: ${new Date(ended).toISOString()}\n`
    + `Время прогона: ${((ended - state.started) / 60000).toFixed(2)} мин\n`
    + `Токены: вход ${usage.input}, кэш ${usage.cached}, выход ${usage.output}; бюджет ${usage.input + usage.output}\n\n`
    + `Завершённые задачи:\n${list('done')}\n\nBlocked:\n${list('blocked')}\n\nralph-failed:\n${list('failed')}\n\n`
    + `Возвраты от проверок: ${state.checkReturns}; от ревью: ${state.reviewReturns}\n\n`
    + `Причина остановки: ${state.reason}\n${state.error ? '\n' + state.error + '\n' : ''}`;
}
