import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { renderPrompt, runAgent } from './agent.ts';
import { runChecks, tailCheckLog } from './checks.ts';
import { formatCommand, log, mustRun, type Context } from './exec.ts';
import { assertClean, commitIssue, ensurePhaseBranch, ensurePhasePr, mergeAndPush, parkBlockedChanges, startIssueBranch } from './git.ts';
import { writeReportSchema } from './report.ts';
import { blockTask, closeTask, commentTask, listTasks, nextTask, type Task } from './tasks.ts';

type Config = { phaseLabel: string; phaseBranch: string; maxIterations: number; checks: string[][] };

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

function loadConfig(path: string): Config {
  const config = JSON.parse(readFileSync(path, 'utf8'));
  if (typeof config.phaseLabel !== 'string' || !config.phaseLabel.trim()
    || typeof config.phaseBranch !== 'string' || !config.phaseBranch.trim()
    || !Number.isSafeInteger(config.maxIterations) || config.maxIterations < 1
    || !Array.isArray(config.checks) || !config.checks.length
    || !config.checks.every((command: unknown) => Array.isArray(command) && command.length
      && command.every(part => typeof part === 'string' && part.length))) throw new Error('Invalid Ralph config');
  return config;
}

async function runIteration(context: Context, task: Task, phase: string, run: string, template: string, config: Config): Promise<boolean> {
  await startIssueBranch(context, phase, task.number);
  const directory = join(run, `issue-${task.number}`), checkLog = join(directory, 'check.log');
  mkdirSync(directory);
  const schema = join(run, 'report.schema.json');
  let feedback: string | undefined;
  try {
    for (let attempt = 1; attempt <= 2; attempt++) {
      writeFileSync(checkLog, '');
      const report = await runAgent(context, directory, renderPrompt(template, task, feedback), schema);
      if (report.status === 'blocked') {
        await blockTask(context, task, report.summary);
        await parkBlockedChanges(context, phase, task.number, run);
        return true;
      }
      if (report.status === 'failed') {
        await commentTask(context, task.number, report.summary);
        return false;
      }
      if (await runChecks(context, config.checks, checkLog)
        && await commitIssue(context, task.number, report.commit_message, checkLog)) {
        await mergeAndPush(context, phase, task.number);
        await closeTask(context, task, report.summary);
        return true;
      }
      feedback = tailCheckLog(checkLog);
      if (attempt === 1) {
        const archive = join(directory, 'attempt-1');
        mkdirSync(archive);
        for (const name of ['prompt.md', 'events.jsonl', 'report.json', 'check.log']) {
          copyFileSync(join(directory, name), join(archive, name));
        }
      }
    }
    await commentTask(context, task.number, `Ralph: вторая попытка не прошла проверки.\n\n${feedback}`);
    return false;
  } catch (error) {
    await commentTask(context, task.number, `Ralph остановлен: ${String(error)}`);
    throw error;
  }
}

function showPlan(task: Task | undefined, phase: string, config: Config): void {
  console.log(task ? `Выбрана задача #${task.number}: ${task.title}` : 'Нет подходящих задач');
  const commands = task ? [
    ['git', 'fetch', 'origin'], ['git', 'switch', '-c', phase, 'origin/main'],
    ['git', 'push', '-u', 'origin', phase], ['git', 'switch', '-c', `issue-${task.number}`, phase],
    ['go', 'env', 'GOCACHE', 'GOMODCACHE'],
    ['codex', 'exec', '--sandbox', 'workspace-write', '--config', 'sandbox_workspace_write.network_access=true', '--json', '--output-schema', '<schema>', '-o', '<report.json>', '--add-dir', '<GOCACHE>', '--add-dir', '<GOMODCACHE>', '-'],
    ['git', 'status', '--porcelain'], ...config.checks, ['git', 'add', '-A'],
    ['git', 'commit', '-m', '<commit_message>'], ['git', 'switch', phase],
    ['git', 'merge', '--no-ff', `issue-${task.number}`], ['git', 'push', 'origin', phase],
    ['gh', 'issue', 'close', String(task.number), '--comment', '<summary>'],
  ] : [];
  console.log('Условный план: ветки обновляются из origin через --ff-only; фаза вливается в ветку задачи через merge; при красных проверках один повтор; blocked сохраняется в stash.');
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
      if (!await runIteration(context, task, phase, run, template, config)) { process.exitCode = 1; return; }
    }
    log(context, `Iteration limit reached (${limit}); phase PR was not created`);
  } catch (error) { log(context, String(error)); process.exitCode = 1; }
}

main().catch(error => { console.error(String(error)); process.exitCode = 1; });
