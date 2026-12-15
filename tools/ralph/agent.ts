import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mustRun, runCommand, type Context } from './exec.ts';
import { parseReport, type Report } from './report.ts';
import { parseUsage } from './summary.ts';
import type { Task } from './tasks.ts';

export function renderPrompt(template: string, task: Task): string {
  const values = { number: String(task.number), title: task.title, body: task.body };
  return template.replace(/\{\{(number|title|body)\}\}/g, (_, key: keyof typeof values) => values[key]);
}

export function renderFixPrompt(template: string, number: number, log: string, review = ''): string {
  const values = { number: String(number), log, review };
  return template.replace(/\{\{(number|log|review)\}\}/g, (_, key: keyof typeof values) => values[key]);
}

export function codexArgs({ schema, report, cache, threadId }: {
  schema: string; report: string; cache: readonly string[]; threadId?: string;
}): string[] {
  return [
    'codex', 'exec', '--sandbox', 'workspace-write', '--config', 'sandbox_workspace_write.network_access=true',
    '--json', '--output-schema', schema, '-o', report,
    ...cache.flatMap(path => ['--add-dir', path]),
    ...(threadId ? ['resume', threadId] : []), '-',
  ];
}

export function readThreadId(eventsFile: string): string | undefined {
  for (const line of readFileSync(eventsFile, 'utf8').split(/\r?\n/)) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (event?.type === 'thread.started') {
      return typeof event.thread_id === 'string' && event.thread_id.trim() ? event.thread_id : undefined;
    }
  }
}

export async function runAgent(context: Context, directory: string, prompt: string, schema: string, attempt: number, threadId?: string): Promise<{ report: Report; threadId?: string; usage: ReturnType<typeof parseUsage> }> {
  const eventsFile = join(directory, `events-${attempt}.jsonl`);
  const reportFile = join(directory, `report-${attempt}.json`);
  const agentLog = join(directory, `agent-${attempt}.log`);
  writeFileSync(join(directory, `prompt-${attempt}.md`), prompt);
  writeFileSync(eventsFile, '');
  writeFileSync(agentLog, '');
  rmSync(reportFile, { force: true });
  const cache = (await mustRun(context, ['go', 'env', 'GOCACHE', 'GOMODCACHE'])).split(/\r?\n/);
  for (const path of cache) mkdirSync(path, { recursive: true });
  const result = await runCommand(context, codexArgs({ schema, report: reportFile, cache, threadId }), {
    input: prompt, stdoutPath: eventsFile, stderrPath: agentLog, env: { RALPH_AGENT: '1' }, capture: false,
  });
  if (result.code !== 0) throw new Error(`codex exec${threadId ? ' resume' : ''} failed with exit=${result.code}; see ${agentLog}`);
  return { usage: parseUsage(readFileSync(eventsFile, 'utf8')), report: parseReport(readFileSync(reportFile, 'utf8')), threadId: readThreadId(eventsFile) ?? threadId };
}

export async function resumeAgent(context: Context, directory: string, threadId: string, prompt: string, schema: string, attempt: number) {
  return runAgent(context, directory, prompt, schema, attempt, threadId);
}
