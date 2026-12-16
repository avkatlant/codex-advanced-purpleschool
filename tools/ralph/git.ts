import { postComment } from './tasks.ts';
import { createHash } from 'node:crypto';
import { readFileSync, lstatSync, readlinkSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { log, mustRun, retryNetwork, runCommand, type Command, type Context } from './exec.ts';

type ResolveConflicts = () => Promise<void>;

async function merge(context: Context, command: Command, resolveConflicts: ResolveConflicts): Promise<void> {
  const result = await runCommand(context, command);
  if (result.code === 0) return;
  if (!await mustRun(context, ['git', 'diff', '--name-only', '--diff-filter=U'])) {
    throw new Error(`Merge failed: ${result.stderr || result.stdout}`);
  }
  await resolveConflicts();
}

export async function assertClean(context: Context): Promise<void> {
  if (await mustRun(context, ['git', 'status', '--porcelain'])) {
    throw new Error('Working tree must be clean; commit or preserve changes before running Ralph');
  }
}

async function exists(context: Context, ref: string): Promise<boolean> {
  const result = await runCommand(context, ['git', 'show-ref', '--verify', '--quiet', ref]);
  if (result.code > 1) throw new Error(`Cannot inspect ${ref}`);
  return result.code === 0;
}

export async function ensurePhaseBranch(context: Context, branch: string): Promise<void> {
  await assertClean(context);
  await mustRun(context, ['git', 'check-ref-format', '--branch', branch]);
  await mustRun(context, ['git', 'fetch', 'origin']);
  const local = await exists(context, `refs/heads/${branch}`);
  const remote = await exists(context, `refs/remotes/origin/${branch}`);
  if (!local) {
    await mustRun(context, ['git', 'switch', '-c', branch, remote ? `origin/${branch}` : 'origin/main']);
  } else {
    await mustRun(context, ['git', 'switch', branch]);
    if (remote) await mustRun(context, ['git', 'merge', '--ff-only', `origin/${branch}`]);
  }
  if (!remote) await pushPhase(context, branch, await mustRun(context, ['git', 'rev-parse', 'HEAD']), false, true);
}

export async function startIssueBranch(context: Context, phase: string, number: number, resolveConflicts: ResolveConflicts): Promise<void> {
  await assertClean(context);
  const branch = `issue-${number}`;
  const local = await exists(context, `refs/heads/${branch}`);
  const remote = await exists(context, `refs/remotes/origin/${branch}`);
  if (!local) {
    await mustRun(context, ['git', 'switch', '-c', branch, remote ? `origin/${branch}` : phase]);
  } else {
    await mustRun(context, ['git', 'switch', branch]);
    if (remote) await mustRun(context, ['git', 'merge', '--ff-only', `origin/${branch}`]);
  }
  await merge(context, ['git', 'merge', '--no-edit', phase], resolveConflicts);
}

export async function commitIssue(context: Context, number: number, message: string, checkLog: string): Promise<boolean> {
  if (!message.trim()) {
    appendFileSync(checkLog, '\nFAIL: empty commit_message\n');
    return false;
  }
  const branch = await mustRun(context, ['git', 'branch', '--show-current']);
  if (branch !== `issue-${number}`) throw new Error(`Unexpected branch: ${branch}`);
  await mustRun(context, ['git', 'add', '-A']);
  const checkedTree = await mustRun(context, ['git', 'write-tree']);
  appendFileSync(checkLog, '\n$ git commit (including pre-commit hooks)\n');
  const result = await runCommand(context, ['git', 'commit', '-m', message], {
    stdoutPath: checkLog, stderrPath: checkLog, capture: false, env: { RALPH_AGENT: '0' },
  });
  appendFileSync(checkLog, `\nexit=${result.code}\n`);
  if (result.code !== 0) return false;
  if (checkedTree !== await mustRun(context, ['git', 'rev-parse', 'HEAD^{tree}'])
    || await mustRun(context, ['git', 'status', '--porcelain'])) {
    await mustRun(context, ['git', 'reset', '--soft', 'HEAD^']);
    appendFileSync(checkLog, '\nFAIL: commit hook changed staged contents; rerun agent and checks before committing\n');
    return false;
  }
  await assertClean(context);
  return true;
}

export async function mergeIssue(context: Context, phase: string, number: number, resolveConflicts: ResolveConflicts): Promise<void> {
  await assertClean(context);
  await mustRun(context, ['git', 'switch', phase]);
  await merge(context, ['git', 'merge', '--no-ff', `issue-${number}`, '-m', `Merge issue-${number} into ${phase}`], resolveConflicts);
}

export async function pushPhase(context: Context, phase: string, sha: string, recovering = false, upstream = false): Promise<void> {
  await retryNetwork(context, async retry => {
    if (recovering || retry) {
      const remote = await mustRun(context, ['git', 'ls-remote', 'origin', `refs/heads/${phase}`], { once: true });
      if (remote.split('\t')[0] === sha) return;
      if (!remote && recovering) throw new Error(`Missing remote branch: ${phase}`);
    }
    if (await mustRun(context, ['git', 'rev-parse', phase]) !== sha) throw new Error(`Branch changed: ${phase}`);
    await mustRun(context, ['git', 'push', ...(upstream ? ['-u'] : []), 'origin', phase]);
  });
}

export async function parkBlockedChanges(context: Context, phase: string, number: number, run: string): Promise<void> {
  if (await mustRun(context, ['git', 'status', '--porcelain'])) {
    await mustRun(context, ['git', 'stash', 'push', '--include-untracked', '-m', `ralph blocked issue-${number} ${run}`]);
    log(context, `Blocked #${number} changes saved in stash ${await mustRun(context, ['git', 'rev-parse', 'stash@{0}'])}`);
  }
  await assertClean(context);
  await mustRun(context, ['git', 'switch', phase]);
}

export async function ensurePhasePr(context: Context, phase: string, body: string): Promise<void> {
  const list = async (once = false) => JSON.parse(await mustRun(context, [
    'gh', 'pr', 'list', '--head', phase, '--base', 'main', '--state', 'all', '--json', 'url',
  ], { once }));
  const prs = await list();
  if (prs.length) {
    await postComment(context, 'pr', prs[0].url, body);
    return;
  }
  await mustRun(context, ['git', 'fetch', 'origin']);
  if (!await exists(context, `refs/remotes/origin/${phase}`)) return;
  const ref = `origin/${phase}`;
  if (!await mustRun(context, ['git', 'log', '--format=%H', `origin/main..${ref}`])) return;
  const url = await retryNetwork(context, async retry => {
    if (retry) {
      const existing = await list(true);
      if (existing.length) return existing[0].url;
    }
    return mustRun(context, ['gh', 'pr', 'create', '--base', 'main', '--head', phase, '--title', `Ralph: ${phase}`, '--body', body]);
  });
  log(context, `Phase PR created: ${url}`);
}

export async function parkFailedChanges(context: Context, phase: string, number: number): Promise<string | undefined> {
  let sha: string | undefined;
  if (await mustRun(context, ['git', 'status', '--porcelain'])) {
    await mustRun(context, ['git', 'stash', 'push', '--include-untracked', '-m', `ralph failed #${number}`]);
    sha = await mustRun(context, ['git', 'rev-parse', 'stash@{0}']);
    log(context, `Failed #${number} changes saved in stash ${sha}`);
  }
  await assertClean(context);
  await mustRun(context, ['git', 'switch', phase]);
  return sha;
}
export async function diffHash(context: Context): Promise<string> {
  const hash = createHash('sha256');
  const diff = await runCommand(context, ['git', 'diff', 'HEAD', '--binary', '--no-ext-diff', '--no-color']);
  if (diff.code !== 0) throw new Error(`Cannot hash diff: ${diff.stderr}`);
  hash.update(String(Buffer.byteLength(diff.stdout)) + ':'); hash.update(diff.stdout);
  const paths = (await mustRun(context, ['git', 'ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean).sort();
  for (const path of paths) {
    const file = join(context.cwd, path), stat = lstatSync(file);
    hash.update(JSON.stringify([path, stat.mode]));
    const content = stat.isSymbolicLink() ? Buffer.from(readlinkSync(file)) : readFileSync(file);
    hash.update(String(content.length) + ':'); hash.update(content);
  }
  return hash.digest('hex');
}
