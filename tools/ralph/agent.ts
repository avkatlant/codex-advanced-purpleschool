import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mustRun, runCommand, type Context } from './exec.ts';
import { parseReport, type Report } from './report.ts';
import type { Task } from './tasks.ts';

export function renderPrompt(template: string, task: Task, feedback?: string): string {
  const values = { number: String(task.number), title: task.title, body: task.body };
  const prompt = template.replace(/\{\{(number|title|body)\}\}/g, (_, key: keyof typeof values) => values[key]);
  return feedback ? `${prompt}\n\nПредыдущие внешние проверки не прошли. Исправь причины.\nПоследние 80 строк check.log:\n\n${feedback}\n` : prompt;
}

export async function runAgent(context: Context, directory: string, prompt: string, schema: string): Promise<Report> {
  writeFileSync(join(directory, 'prompt.md'), prompt);
  writeFileSync(join(directory, 'events.jsonl'), '');
  rmSync(join(directory, 'report.json'), { force: true });
  const caches = (await mustRun(context, ['go', 'env', 'GOCACHE', 'GOMODCACHE'])).split(/\r?\n/);
  for (const cache of caches) mkdirSync(cache, { recursive: true });
  const result = await runCommand(context, [
    'codex', 'exec', '--sandbox', 'workspace-write', '--config', 'sandbox_workspace_write.network_access=true',
    '--json', '--output-schema', schema, '-o', join(directory, 'report.json'),
    ...caches.flatMap(cache => ['--add-dir', cache]), '-',
  ], { input: prompt, stdoutPath: join(directory, 'events.jsonl'), env: { RALPH_AGENT: '1' }, capture: false,
    stderrPath: join(directory, 'check.log') });
  if (result.code !== 0) throw new Error(`codex exec failed with exit=${result.code}; see check.log`);
  return parseReport(readFileSync(join(directory, 'report.json'), 'utf8'));
}
