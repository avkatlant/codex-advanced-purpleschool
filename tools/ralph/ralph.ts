import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { codexArgs } from './agent.ts';
import { formatCommand, log, type Context } from './exec.ts';
import { assertClean, ensurePhaseBranch, ensurePhasePr } from './git.ts';
import { writeReportSchema } from './report.ts';
import { listTasks, nextTask, type Task } from './tasks.ts';
import { loadConfig, type Config } from './config.ts';
import { runIteration } from './iteration.ts';
import { reviewArgs } from './review.ts';

function parseOptions() {
  const { values } = parseArgs({ options: {
    phase: { type: 'string' }, 'dry-run': { type: 'boolean', default: false },
    'max-iterations': { type: 'string' },
  } });
  if (!values.phase || !/^[1-9]\d*$/.test(values.phase)) throw new Error('--phase must be a positive integer');
  if (values['max-iterations'] !== undefined && !/^[1-9]\d*$/.test(values['max-iterations'])) {
    throw new Error('--max-iterations must be a positive integer');
  }
  return values;
}

function showPlan(task: Task | undefined, phase: string, config: Config): void {
  console.log(task ? `Выбрана задача #${task.number}: ${task.title}` : 'Нет подходящих задач');
  const commands = task ? [
    ['git', 'fetch', 'origin'], ['git', 'switch', '-c', phase, 'origin/main'],
    ['git', 'push', '-u', 'origin', phase], ['git', 'switch', '-c', `issue-${task.number}`, phase],
    ['go', 'env', 'GOCACHE', 'GOMODCACHE'],
    codexArgs({ schema: '<schema>', report: '<report-1.json>', cache: ['<GOCACHE>', '<GOMODCACHE>'] }),
    codexArgs({ schema: '<schema>', report: '<report-N.json>', cache: ['<GOCACHE>', '<GOMODCACHE>'], threadId: '<thread_id>' }),
    ['git', 'status', '--porcelain'], ...config.checks, ['git', 'add', '-A'],
    ...(config.review.enabled ? [
      ['git', 'diff', '--cached', '--no-color'], reviewArgs('<review.schema.json>', '<review-N.json>'),
    ] : []),
    ['git', 'commit', '-m', '<commit_message>'], ['git', 'switch', phase],
    ['git', 'merge', '--no-ff', `issue-${task.number}`], ['git', 'push', 'origin', phase],
    ['gh', 'issue', 'close', String(task.number), '--comment', '<summary>'],
  ] : [];
  console.log(`Условный план: ветки обновляются из origin через --ff-only; конфликты merge решает отдельный вызов Codex с внешними проверками; при красных проверках до ${config.maxFixAttempts} возвратов через resume и один fallback с нуля на задачу; blocked сохраняется в stash.`);
  console.log(config.review.enabled ? 'Зелёные проверки → read-only ревью → approve → коммит; замечания расходуют общий maxFixAttempts.' : 'Ревью выключено.');
  for (const command of commands) console.log(formatCommand(command));
  console.log(`После исчерпания задач: найти PR ${phase} → main; создать при отсутствии и наличии коммитов.`);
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
    return showPlan(await nextTask(context, await listTasks(context, label)), phase, config);
  }
  const run = join(root, '.ralph/runs', new Date().toISOString().replaceAll(':', '-') + `-${process.pid}`);
  mkdirSync(run, { recursive: true });
  context.logPath = join(run, 'run.log');
  try {
    await assertClean(context);
    writeReportSchema(join(run, 'report.schema.json'));
    const template = readFileSync(join(root, 'tools/ralph/ralph.md'), 'utf8');
    const fixTemplate = readFileSync(join(root, 'tools/ralph/ralph-fix.md'), 'utf8');
    let prepared = false;
    for (let iteration = 0; iteration < limit; iteration++) {
      const tasks = await listTasks(context, label), task = await nextTask(context, tasks);
      if (!task) {
        log(context, 'Нет подходящих задач');
        await ensurePhasePr(context, phase, tasks.map(task => task.number));
        return;
      }
      log(context, `Iteration ${iteration + 1}/${limit}: #${task.number} ${task.title}`);
      if (!prepared) { await ensurePhaseBranch(context, phase); prepared = true; }
      if (!await runIteration(context, task, phase, run, template, fixTemplate, config)) { process.exitCode = 1; return; }
    }
    log(context, `Iteration limit reached (${limit}); phase PR was not created`);
  } catch (error) { log(context, String(error)); process.exitCode = 1; }
}

main().catch(error => { console.error(String(error)); process.exitCode = 1; });
