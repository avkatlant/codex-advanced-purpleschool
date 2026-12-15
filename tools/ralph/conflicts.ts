import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runAgent } from './agent.ts';
import { runChecks } from './checks.ts';
import { mustRun, runCommand, type Context } from './exec.ts';
import { assertClean } from './git.ts';
import type { Task } from './tasks.ts';
import type { Config } from './config.ts';

export async function resolveMergeConflicts(context: Context, task: Task, phase: string, directory: string, schema: string, checks: Config['checks']): Promise<void> {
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
  if (!await runChecks(context, checks, mergeLog, false)) throw new Error(`Conflict resolution checks failed; see ${mergeLog}`);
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
}
