import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { codexArgs, renderFixPrompt, renderPrompt, resumeAgent, runAgent } from './agent.ts';
import { runChecks, tailCheckLog } from './checks.ts';
import { formatCommand, log, mustRun, runCommand, type Context } from './exec.ts';
import { assertClean, commitIssue, ensurePhaseBranch, ensurePhasePr, mergeAndPush, parkBlockedChanges, startIssueBranch } from './git.ts';
import { writeReportSchema } from './report.ts';
import { blockTask, closeTask, commentTask, listTasks, nextTask, type Task } from './tasks.ts';

type Config = { phaseLabel: string; phaseBranch: string; maxIterations: number; maxFixAttempts: number; checks: string[][] };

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
    || !Number.isSafeInteger(config.maxFixAttempts) || config.maxFixAttempts < 1
    || !Array.isArray(config.checks) || !config.checks.length
    || !config.checks.every((command: unknown) => Array.isArray(command) && command.length
      && command.every(part => typeof part === 'string' && part.length))) throw new Error('Invalid Ralph config');
  return config;
}

async function runIteration(context: Context, task: Task, phase: string, run: string, template: string, fixTemplate: string, config: Config): Promise<boolean> {
  const directory = join(run, `issue-${task.number}`);
  mkdirSync(directory);
  const schema = join(run, 'report.schema.json');
  const resolveConflicts = async () => {
    const branch = await mustRun(context, ['git', 'branch', '--show-current']);
    const head = await mustRun(context, ['git', 'rev-parse', 'HEAD']);
    const merging = await mustRun(context, ['git', 'rev-parse', 'MERGE_HEAD']);
    const conflicts = await mustRun(context, ['git', 'diff', '--name-only', '--diff-filter=U']);
    const mergeDirectory = join(directory, branch === phase ? 'merge-into-phase' : 'merge-into-issue');
    mkdirSync(mergeDirectory);
    const mergeLog = join(mergeDirectory, 'check-1.log');
    const { report } = await runAgent(context, mergeDirectory, `Разреши конфликты слияния для задачи #${task.number}: ${task.title}.
Прочитай AGENTS.md и правила затронутых каталогов. Git уже начал merge в ветке ${branch}.
Сохрани смысл изменений обеих сторон, изучи git diff и версии :1:, :2:, :3: при необходимости.
Изменяй только файлы, необходимые для разрешения конфликтов. Для конфликта удаления удали файл, если это правильное решение.
Не выполняй операции записи Git, git add, commit, reset, checkout, merge, abort, push или gh.
Не меняй .ralph/, настройки раннера или проверки ради успешного результата.
Скрипт подготовит индекс, выполнит полные проверки и завершит merge. Если решить безопасно нельзя, верни failed или blocked.
Ответь по JSON-схеме status, summary, commit_message; commit_message можно оставить пустым.
Конфликтующие файлы:
${conflicts}

Полный текст задачи:
${task.body}
`, schema, 1);
    if (report.status !== 'done') throw new Error(`Conflict resolution ${report.status}: ${report.summary}`);
    if (branch !== await mustRun(context, ['git', 'branch', '--show-current'])
      || head !== await mustRun(context, ['git', 'rev-parse', 'HEAD'])
      || merging !== await mustRun(context, ['git', 'rev-parse', 'MERGE_HEAD'])) {
      throw new Error('Agent changed merge state');
    }
    await mustRun(context, ['git', 'add', '-A']);
    await mustRun(context, ['git', 'diff', '--cached', '--check']);
    const tree = await mustRun(context, ['git', 'write-tree']);
    if (!await runChecks(context, config.checks, mergeLog, false)) throw new Error(`Conflict resolution checks failed; see ${mergeLog}`);
    await mustRun(context, ['git', 'diff', '--exit-code']);
    if (tree !== await mustRun(context, ['git', 'write-tree'])) throw new Error('Checks changed merge contents');
    const commit = await runCommand(context, ['git', 'commit', '--no-edit'], {
      stdoutPath: mergeLog, stderrPath: mergeLog, capture: false, env: { RALPH_AGENT: '0' },
    });
    if (commit.code !== 0) throw new Error(`Merge commit failed; see ${mergeLog}`);
    if (tree !== await mustRun(context, ['git', 'rev-parse', 'HEAD^{tree}'])) {
      throw new Error('Merge commit hook changed checked contents; stopping before publication');
    }
    await assertClean(context);
  };
  try {
    await startIssueBranch(context, phase, task.number, resolveConflicts);
    let attempt = 1, fallbackUsed = false;
    let result = await runAgent(context, directory, renderPrompt(template, task), schema, attempt);
    for (let fixes = 0; ; fixes++) {
      const { report } = result;
      const checkLog = join(directory, `check-${attempt}.log`);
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
        await mergeAndPush(context, phase, task.number, resolveConflicts);
        await closeTask(context, task, report.summary);
        return true;
      }
      const feedback = tailCheckLog(checkLog);
      if (fixes === config.maxFixAttempts) {
        await commentTask(context, task.number, `Ralph: исчерпаны ${config.maxFixAttempts} возврата на исправление.\n\n${feedback}`);
        return false;
      }
      const fixPrompt = renderFixPrompt(fixTemplate, task.number, feedback);
      try {
        if (!result.threadId) throw new Error('thread_id not found in thread.started events');
        result = await resumeAgent(context, directory, result.threadId, fixPrompt, schema, ++attempt);
      } catch (error) {
        log(context, `Resume unavailable for #${task.number}: ${String(error)}`);
        if (fallbackUsed) throw new Error('Fresh-start fallback already used for this task');
        fallbackUsed = true;
        log(context, `Starting one fresh-agent fallback for #${task.number}`);
        result = await runAgent(context, directory, `${renderPrompt(template, task)}\n\n${fixPrompt}`, schema, ++attempt);
      }
    }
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
    codexArgs({ schema: '<schema>', report: '<report-1.json>', cache: ['<GOCACHE>', '<GOMODCACHE>'] }),
    codexArgs({ schema: '<schema>', report: '<report-N.json>', cache: ['<GOCACHE>', '<GOMODCACHE>'], threadId: '<thread_id>' }),
    ['git', 'status', '--porcelain'], ...config.checks, ['git', 'add', '-A'],
    ['git', 'commit', '-m', '<commit_message>'], ['git', 'switch', phase],
    ['git', 'merge', '--no-ff', `issue-${task.number}`], ['git', 'push', 'origin', phase],
    ['gh', 'issue', 'close', String(task.number), '--comment', '<summary>'],
  ] : [];
  console.log(`Условный план: ветки обновляются из origin через --ff-only; конфликты merge решает отдельный вызов Codex с внешними проверками; при красных проверках до ${config.maxFixAttempts} возвратов через resume и один fallback с нуля на задачу; blocked сохраняется в stash.`);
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
