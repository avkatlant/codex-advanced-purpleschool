import { recoverPublication } from './publication.ts';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { codexArgs } from './agent.ts';
import { AuthenticationError, NetworkError, formatCommand, log, type Context } from './exec.ts';
import { assertClean, ensurePhaseBranch, ensurePhasePr } from './git.ts';
import { writeReportSchema } from './report.ts';
import { listTasks, nextTask, type Task } from './tasks.ts';
import { loadConfig, type Config } from './config.ts';
import { runIteration } from './iteration.ts';
import { preflight } from './preflight.ts';
import { collectUsage, renderSummary, stopReasons, type Summary } from './summary.ts';
import { budgetStop, consecutiveFailures } from './run-state.ts';
import { reviewArgs } from './review.ts';

function reason(error: unknown): string {
  if (error instanceof NetworkError) return 'network_error';
  if (error instanceof AuthenticationError) return 'authentication_error';
  return stopReasons.error;
}

function parseOptions() {
  const { values } = parseArgs({ options: {
    phase: { type: 'string' }, 'dry-run': { type: 'boolean', default: false },
    'skip-preflight': { type: 'boolean', default: false },
    'max-iterations': { type: 'string' },
  } });
  if (!values.phase || !/^[1-9]\d*$/.test(values.phase)) throw new Error('--phase must be a positive integer');
  if (values['max-iterations'] !== undefined && !/^[1-9]\d*$/.test(values['max-iterations'])) {
    throw new Error('--max-iterations must be a positive integer');
  }
  return values;
}

function showPlan(task: Task | undefined, phase: string, config: Config, skipPreflight: boolean): void {
  console.log(task ? `Выбрана задача #${task.number}: ${task.title}` : 'Нет подходящих задач');
  console.log(skipPreflight ? 'Preflight пропущен' : 'Preflight на чистой ветке фазы → preflight.log');
  if (!skipPreflight) for (const command of config.checks) console.log(formatCommand(command));
  const beforeReview = config.review.enabled && config.beforeReview;
  const commands = task ? [
    ['git', 'fetch', 'origin'], ['git', 'switch', '-c', phase, 'origin/main'],
    ['git', 'push', '-u', 'origin', phase], ['git', 'switch', '-c', `issue-${task.number}`, phase],
    ['go', 'env', 'GOCACHE', 'GOMODCACHE'],
    codexArgs({ schema: '<schema>', report: '<report-1.json>', cache: ['<GOCACHE>', '<GOMODCACHE>'] }),
    codexArgs({ schema: '<schema>', report: '<report-N.json>', cache: ['<GOCACHE>', '<GOMODCACHE>'], threadId: '<thread_id>' }),
    ['git', 'status', '--porcelain'], ...(beforeReview || config.checks), ['git', 'add', '-A'],
    ...(config.review.enabled ? [
      ['git', 'diff', '--cached', '--no-color'], reviewArgs('<review.schema.json>', '<review-N.json>'),
    ] : []),
    ...(beforeReview ? config.checks : []),
    ['git', 'commit', '-m', '<commit_message>'], ['git', 'switch', phase],
    ['git', 'merge', '--no-ff', `issue-${task.number}`], ['git', 'push', 'origin', phase],
    ['gh', 'issue', 'close', String(task.number), '--comment', '<summary>'],
  ] : [];
  console.log(`Условный план: ветки обновляются из origin через --ff-only; конфликты merge решает отдельный вызов Codex с внешними проверками; при красных проверках до ${config.maxFixAttempts} возвратов через resume и один fallback с нуля на задачу; blocked сохраняется в stash.`);
  console.log(config.review.enabled ? 'Зелёные проверки → read-only ревью → approve → коммит после всех проверок; замечания расходуют общий maxFixAttempts.' : 'Ревью выключено.');
  for (const command of commands) console.log(formatCommand(command));
  console.log(`При остановке: summary.md → PR ${phase} → main (описание нового или комментарий существующего).`);
  console.log(`ralph-failed → stash и следующая задача; предохранитель ${config.maxConsecutiveFailures}; бюджеты: минуты ${config.maxMinutes ?? 'без лимита'}, токены ${config.maxTokens ?? 'без лимита'}.`);
}

async function main(): Promise<void> {
  const options = parseOptions();
  const root = resolve(dirname(import.meta.filename), '../..');
  const config = loadConfig(join(root, 'tools/ralph/ralph.config.json'));
  const phase = config.phaseBranch.replaceAll('{{phase}}', options.phase!);
  const label = config.phaseLabel.replaceAll('{{phase}}', options.phase!);
  const limit = Number(options['max-iterations'] ?? config.maxIterations);
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid iteration limit');
  const context: Context = { cwd: root };
  if (options['dry-run']) {
    await assertClean(context);
    return showPlan(await nextTask(context, await listTasks(context, label)), phase, config, options['skip-preflight']);
  }
  const run = join(root, '.ralph/runs', new Date().toISOString().replaceAll(':', '-') + `-${process.pid}`);
  mkdirSync(run, { recursive: true });
  context.logPath = join(run, 'run.log');
  const state: Summary = { phase, started: Date.now(), outcomes: [], checkReturns: 0, reviewReturns: 0, reason: stopReasons.iterations };
  let prepared = false;
  try {
    await assertClean(context);
    writeReportSchema(join(run, 'report.schema.json'));
    const template = readFileSync(join(root, 'tools/ralph/ralph.md'), 'utf8');
    const fixTemplate = readFileSync(join(root, 'tools/ralph/ralph-fix.md'), 'utf8');
    const recovered = await recoverPublication(context, phase);
    if (recovered) state.outcomes.push(recovered);
    await ensurePhaseBranch(context, phase);
    prepared = true;
    if (!options['skip-preflight'] && !await preflight(context, config.checks, run)) {
      state.reason = stopReasons.preflight; process.exitCode = 1; return;
    }
    let failures = 0;
    for (let iteration = 0; iteration < limit; iteration++) {
      const budget = budgetStop(config, state.started, collectUsage(run));
      if (budget) { state.reason = stopReasons[budget]; break; }
      const tasks = await listTasks(context, label);
      const task = await nextTask(context, tasks, state.outcomes);
      if (!task) { state.reason = stopReasons.tasks; break; }
      log(context, `Iteration ${iteration + 1}/${limit}: #${task.number} ${task.title}`);
      const outcome = await runIteration(context, task, phase, run, template, fixTemplate, config, state);
      failures = consecutiveFailures(failures, outcome.status);
      if (failures >= config.maxConsecutiveFailures) {
        state.reason = `${stopReasons.fuse}: ${failures} ralph-failed подряд`; process.exitCode = 1; break;
      }
      const reached = budgetStop(config, state.started, collectUsage(run));
      if (reached) { state.reason = stopReasons[reached]; break; }
    }
  } catch (error) {
    state.reason = reason(error); state.error = String(error);
    log(context, state.error); process.exitCode = 1;
  } finally {
    const path = join(run, 'summary.md');
    const save = () => { const body = renderSummary(state, collectUsage(run)); writeFileSync(path, body); return body; };
    try {
      const body = save();
      if (prepared && !['network_error', 'authentication_error'].includes(state.reason)) await ensurePhasePr(context, phase, body);
    } catch (error) {
      if (!state.error) state.reason = reason(error);
      state.error = [state.error, `Финализация: ${String(error)}`].filter(Boolean).join('\n');
      log(context, state.error); process.exitCode = 1; save();
    } finally { console.log(path); }
  }
}

main().catch(error => {
  console.error(String(error)); process.exitCode = 1;
  if (process.argv.includes('--dry-run')) return;
  const run = resolve(dirname(import.meta.filename), '../../.ralph/runs', new Date().toISOString().replaceAll(':', '-') + `-${process.pid}-startup`);
  mkdirSync(run, { recursive: true });
  const path = join(run, 'summary.md');
  writeFileSync(join(run, 'run.log'), String(error) + '\n');
  writeFileSync(path, renderSummary({ phase: 'не определена (ошибка запуска)', started: Date.now(), outcomes: [],
    checkReturns: 0, reviewReturns: 0, reason: stopReasons.error, error: String(error) }, { input: 0, cached: 0, output: 0 }));
  console.log(path);
});
