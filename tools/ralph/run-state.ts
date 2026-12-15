import type { Config } from './config.ts';
import type { Outcome, Usage } from './summary.ts';
export function consecutiveFailures(count: number, status: Outcome['status']): number {
  return status === 'done' ? 0 : status === 'failed' ? count + 1 : count;
}
export function noProgress(previous: string | undefined, current: string): boolean {
  return previous !== undefined && previous === current;
}
export function budgetStop(config: Config, started: number, usage: Usage, now = Date.now()) {
  if (config.maxMinutes !== undefined && now - started >= config.maxMinutes * 60000) return 'maxMinutes';
  if (config.maxTokens !== undefined && usage.input + usage.output >= config.maxTokens) return 'maxTokens';
}
