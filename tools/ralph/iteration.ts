import { publish } from './publication.ts';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { renderFixPrompt, renderPrompt, resumeAgent, runAgent } from './agent.ts';
import { runChecks, tailCheckLog } from './checks.ts';
import { AuthenticationError, NetworkError, log, type Context } from './exec.ts';
import { commitIssue, mergeIssue, parkBlockedChanges, parkFailedChanges, diffHash, startIssueBranch } from './git.ts';
import { blockTask, commentTask, markFailed, type Task } from './tasks.ts';
import { resolveMergeConflicts } from './conflicts.ts';
import { ReviewFailed, reviewFeedback, runReview, type ReviewReport } from './review.ts';
import { noProgress } from './run-state.ts';
import type { Outcome, Summary } from './summary.ts';
import type { Config } from './config.ts';

export async function runIteration(context: Context, task: Task, phase: string, run: string, template: string, fixTemplate: string, config: Config, state: Summary): Promise<Outcome> {
  const directory = join(run, `issue-${task.number}`);
  mkdirSync(directory);
  const schema = join(run, 'report.schema.json');
  const resolveConflicts = () => resolveMergeConflicts(context, task, phase, directory, schema, config.checks);
  const failed = async (reason: string, details = ''): Promise<Outcome> => {
    const sha = await parkFailedChanges(context, phase, task.number);
    const outcome: Outcome = { number: task.number, status: 'failed', reason };
    state.outcomes.push(outcome);
    await markFailed(context, task, reason, details, sha);
    return outcome;
  };
  try {
    await startIssueBranch(context, phase, task.number, resolveConflicts);
    let attempt = 1, fallbackUsed = false, reviewRound = 0;
    let lastDetails = '';
    let previousHash: string | undefined;
    let previousReview: ReviewReport | undefined;
    let result = await runAgent(context, directory, renderPrompt(template, task), schema, attempt);
    for (let fixes = 0; ; fixes++) {
      const { report } = result;
      let checkLog = join(directory, `check-${attempt}.log`);
      if (report.status === 'blocked') {
        await blockTask(context, task, report.summary);
        await parkBlockedChanges(context, phase, task.number, run);
        const outcome: Outcome = { number: task.number, status: 'blocked', reason: report.summary };
        state.outcomes.push(outcome);
        return outcome;
      }
      if (report.status === 'failed') {
        return failed(report.summary, lastDetails);
      }
      let feedback = '', reviewNotes = '';
      const beforeReview = config.review.enabled && config.beforeReview;
      if (await runChecks(context, beforeReview || config.checks, checkLog)) {
        let approved = true;
        if (config.review.enabled) {
          const review = await runReview(context, task, directory, reviewRound + 1, config.review.blockingPriorities, previousReview);
          reviewRound = review.round;
          previousReview = review.report;
          approved = !review.blocking;
          reviewNotes = review.blocking ? reviewFeedback(review.report, config.review.blockingPriorities) || 'Ревью требует исправлений' : '';
        }
        if (approved && beforeReview) {
          const reviewed = await diffHash(context);
          checkLog = join(directory, `final-${attempt}.log`);
          approved = await runChecks(context, config.checks, checkLog);
          if (approved && reviewed !== await diffHash(context)) {
            approved = false;
            feedback = 'Финальные проверки изменили файлы после ревью';
          }
        }
        if (approved && await commitIssue(context, task.number, report.commit_message, checkLog)) {
          await mergeIssue(context, phase, task.number, resolveConflicts);
          const outcome = await publish(context, phase, task.number, report.summary + (config.review.enabled ? '\n\nзамечания ревью — выше' : ''));
          state.outcomes.push(outcome);
          return outcome;
        }
      }
      if (!reviewNotes && !feedback) feedback = tailCheckLog(checkLog);
      lastDetails = reviewNotes || feedback;
      if (fixes === config.maxFixAttempts) {
        return failed(`исчерпан лимит возвратов на исправление (${config.maxFixAttempts})`, reviewNotes || feedback);
      }
      const hash = await diffHash(context);
      if (noProgress(previousHash, hash)) return failed('нет прогресса', reviewNotes || feedback);
      previousHash = hash;
      if (reviewNotes) state.reviewReturns++; else state.checkReturns++;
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
    if (error instanceof ReviewFailed) return failed(`двойное падение ревьюера: ${error.message}`);
    if (!(error instanceof NetworkError || error instanceof AuthenticationError)) {
      try { await commentTask(context, task.number, `Ralph остановлен: ${String(error)}`); }
      catch (failure) { log(context, `Ошибка комментария: ${String(failure)}`); }
    }
    throw error;
  }
}

