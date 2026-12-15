import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { log, mustRun, runCommand, type Context } from './exec.ts';
import { parseUsage, emptyUsage } from './summary.ts';
import { renderReviewComment } from './review-comment.ts';
import type { Task } from './tasks.ts';

export { renderReviewComment } from './review-comment.ts';
export class ReviewFailed extends Error {}
export class ReviewerMutation extends Error {}

export type Finding = { priority: number; title: string; body: string; file: string; line: number };
export type ReviewReport = {
  summary: string; criteria: { criterion: string; met: boolean; evidence: string }[]; findings: Finding[];
};

export function reviewArgs(schema: string, report: string): string[] {
  return ['codex', 'exec', '--sandbox', 'read-only', '--ephemeral', '--json', '--output-schema', schema, '-o', report, '-'];
}

export function parseReview(source: string): ReviewReport {
  const value = JSON.parse(source);
  const keys = (item: unknown, required: string[]) => item !== null && typeof item === 'object' && !Array.isArray(item)
    && Object.keys(item).length === required.length && required.every(key => Object.hasOwn(item, key));
  if (!keys(value, ['summary', 'criteria', 'findings']) || typeof value.summary !== 'string'
    || !Array.isArray(value.criteria) || !value.criteria.every((item: ReviewReport['criteria'][number]) =>
      keys(item, ['criterion', 'met', 'evidence']) && typeof item.criterion === 'string'
      && typeof item.met === 'boolean' && typeof item.evidence === 'string')
    || !Array.isArray(value.findings) || !value.findings.every((item: Finding) =>
      keys(item, ['priority', 'title', 'body', 'file', 'line']) && [0, 1, 2, 3].includes(item.priority)
      && typeof item.title === 'string' && typeof item.body === 'string' && typeof item.file === 'string' && Number.isInteger(item.line))) {
    throw new Error('Invalid review report');
  }
  return value;
}

export function verdict(report: ReviewReport, blockingPriorities: number[]) {
  return {
    blocking: report.criteria.some(item => !item.met) || report.findings.some(item => blockingPriorities.includes(item.priority)),
    nonBlocking: report.findings.filter(item => !blockingPriorities.includes(item.priority)),
  };
}

export function formatFindings(findings: Finding[]): string {
  return findings.map(item => `- P${item.priority}: ${item.title} (${item.file}:${item.line})\n  ${item.body}`).join('\n');
}

export function reviewFeedback(report: ReviewReport, blockingPriorities: number[]): string {
  return [report.summary, ...report.criteria.filter(item => !item.met).map(item => `- ${item.criterion}: ${item.evidence}`),
    formatFindings(report.findings.filter(item => blockingPriorities.includes(item.priority)))].filter(Boolean).join('\n');
}

export function renderReviewPrompt(template: string, task: Task, diff: string, previous?: ReviewReport): string {
  const values = { number: String(task.number), title: task.title, body: task.body, diff,
    previous: previous ? JSON.stringify(previous, null, 2) : 'Нет' };
  return template.replace(/\{\{(number|title|body|diff|previous)\}\}/g, (_, key: keyof typeof values) => values[key]);
}

export async function runReview(context: Context, task: Task, directory: string, round: number, blockingPriorities: number[], previous?: ReviewReport) {
  const template = readFileSync(join(context.cwd, 'tools/ralph/ralph-review.md'), 'utf8');
  const schema = join(context.cwd, 'tools/ralph/review.schema.json');
  await mustRun(context, ['git', 'add', '-A']);
  const tree = await mustRun(context, ['git', 'write-tree']);
  const head = await mustRun(context, ['git', 'rev-parse', 'HEAD']);
  const status = await mustRun(context, ['git', 'status', '--porcelain']);
  const usage = emptyUsage();
  for (let attempt = 0; attempt < 2; attempt++, round++) {
    const prefix = join(directory, `review-${round}`);
    writeFileSync(`${prefix}.diff`, '');
    const diff = await runCommand(context, ['git', 'diff', '--cached', '--no-color', '--no-ext-diff'], {
      stdoutPath: `${prefix}.diff`, capture: false,
    });
    if (diff.code !== 0) throw new Error('Cannot save review diff');
    const prompt = renderReviewPrompt(template, task, `${prefix}.diff`, previous);
    writeFileSync(`${prefix}.md`, prompt);
    writeFileSync(`${prefix}.jsonl`, '');
    writeFileSync(`${prefix}.log`, '');
    try {
      const result = await runCommand(context, reviewArgs(schema, `${prefix}.json`), {
        input: prompt, stdoutPath: `${prefix}.jsonl`, stderrPath: `${prefix}.log`, capture: false,
        env: { RALPH_AGENT: '1' },
      });
      const unstaged = await runCommand(context, ['git', 'diff', '--exit-code']);
      if (unstaged.code !== 0 || tree !== await mustRun(context, ['git', 'write-tree']) || head !== await mustRun(context, ['git', 'rev-parse', 'HEAD'])
        || status !== await mustRun(context, ['git', 'status', '--porcelain'])) {
        throw new ReviewerMutation('Reviewer changed repository state');
      }
      if (result.code !== 0) throw new Error(`Reviewer exit=${result.code}; see ${prefix}.log`);
      const report = parseReview(readFileSync(`${prefix}.json`, 'utf8'));
      const decision = verdict(report, blockingPriorities);
      const counts = [0, 1, 2, 3].map(priority => `P${priority}=${report.findings.filter(item => item.priority === priority).length}`);
      log(context, `Review ${round}: ${counts.join(' ')} unmet=${JSON.stringify(report.criteria.filter(item => !item.met).map(item => item.criterion))} ${decision.blocking ? 'changes' : 'approve'}`);
      try {
        const published = await runCommand(context, ['gh', 'issue', 'comment', String(task.number), '--body-file', '-'], {
          input: renderReviewComment(report, round, { ...decision, previous }),
        });
        if (published.code !== 0) log(context, `Review comment failed: ${published.stderr || published.stdout}`);
      } catch (error) { log(context, `Review comment failed: ${String(error)}`); }
      return { report, round, usage, ...decision };
    } catch (error) {
      log(context, `Review ${round}: error ${String(error)}`);
      if (error instanceof ReviewerMutation) throw error;
      if (attempt === 1) throw new ReviewFailed(String(error));
    } finally {
      const current = parseUsage(readFileSync(`${prefix}.jsonl`, 'utf8'));
      for (const key of ['input', 'cached', 'output'] as const) usage[key] += current[key];
    }
  }
  throw new Error('Review did not complete');
}
