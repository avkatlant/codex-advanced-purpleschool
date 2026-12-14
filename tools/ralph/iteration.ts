import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { renderFixPrompt, renderPrompt, resumeAgent, runAgent } from './agent.ts';
import { runChecks, tailCheckLog } from './checks.ts';
import { log, type Context } from './exec.ts';
import { commitIssue, mergeAndPush, parkBlockedChanges, startIssueBranch } from './git.ts';
import { blockTask, closeTask, commentTask, type Task } from './tasks.ts';
import { resolveMergeConflicts } from './conflicts.ts';
import { formatFindings, reviewFeedback, runReview, type ReviewReport } from './review.ts';
import type { Config } from './config.ts';

export async function runIteration(context: Context, task: Task, phase: string, run: string, template: string, fixTemplate: string, config: Config): Promise<boolean> {
  const directory = join(run, `issue-${task.number}`);
  mkdirSync(directory);
  const schema = join(run, 'report.schema.json');
  const resolveConflicts = () => resolveMergeConflicts(context, task, phase, directory, schema, config.checks);
  try {
    await startIssueBranch(context, phase, task.number, resolveConflicts);
    let attempt = 1, fallbackUsed = false, reviewRound = 0;
    let previousReview: ReviewReport | undefined;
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
      let feedback = '', reviewNotes = '';
      if (await runChecks(context, config.checks, checkLog)) {
        let approved = true, nonBlocking = '';
        if (config.review.enabled) {
          const review = await runReview(context, task, directory, reviewRound + 1, config.review.blockingPriorities, previousReview);
          reviewRound = review.round;
          previousReview = review.report;
          approved = !review.blocking;
          reviewNotes = review.blocking ? reviewFeedback(review.report, config.review.blockingPriorities) : '';
          nonBlocking = formatFindings(review.nonBlocking);
        }
        if (approved && await commitIssue(context, task.number, report.commit_message, checkLog)) {
          await mergeAndPush(context, phase, task.number, resolveConflicts);
          await closeTask(context, task, report.summary + (nonBlocking ? `\n\nНеблокирующие замечания ревью:\n${nonBlocking}` : ''));
          return true;
        }
      }
      if (!reviewNotes) feedback = tailCheckLog(checkLog);
      if (fixes === config.maxFixAttempts) {
        await commentTask(context, task.number, `Ralph: исчерпаны ${config.maxFixAttempts} возврата на исправление.\n\n${reviewNotes || feedback}`);
        return false;
      }
      const fixPrompt = renderFixPrompt(fixTemplate, task.number, feedback, reviewNotes);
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

