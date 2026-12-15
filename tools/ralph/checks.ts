import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { formatCommand, mustRun, runCommand, type Command, type Context } from './exec.ts';

export async function runChecks(context: Context, commands: Command[], path: string, requireChanges = true): Promise<boolean> {
  writeFileSync(path, '');
  const changed = await mustRun(context, ['git', 'status', '--porcelain']);
  appendFileSync(path, changed ? `${changed}\n` : requireChanges ? 'FAIL: working tree has no changes\n' : 'Merge keeps the current tree\n');
  let green = !requireChanges || Boolean(changed);
  for (const command of commands) {
    appendFileSync(path, `\n$ ${formatCommand(command)}\n`);
    const result = await runCommand(context, command, {
      stdoutPath: path, stderrPath: path, capture: false,
      env: { RALPH_AGENT: '0' },
    });
    appendFileSync(path, `\nexit=${result.code}\n`);
    if (result.code !== 0) green = false;
  }
  return green;
}

export function tailCheckLog(path: string): string {
  return readFileSync(path, 'utf8').trimEnd().split('\n').slice(-80).join('\n');
}
