const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');
const { basename, join } = require('node:path');
const file = process.env.RALPH_TEST_STATE;
const state = JSON.parse(readFileSync(file, 'utf8'));
const tool = basename(process.argv[1]);
const args = process.argv.slice(2);
state.calls.push({ tool, args, agent: process.env.RALPH_AGENT });
const save = () => writeFileSync(file, JSON.stringify(state));
const output = value => process.stdout.write(JSON.stringify(value));
let exit = 0;
if (tool === 'go') {
  process.stdout.write(args.slice(1).map(key => key === 'GOCACHE' ? process.env.RALPH_TEST_CACHE : process.env.RALPH_TEST_MODCACHE).join('\n'));
} else if (tool === 'gh') {
  if (args[0] === 'label' && args[1] === 'list') {
    output(state.labels ?? []);
  } else if (args[0] === 'label' && args[1] === 'create') {
    state.labels ??= [];
    if (state.labels.some(label => label.name === args[2])) throw new Error('Label already exists');
    state.labels.push({ name: args[2] });
  } else if (args[0] === 'issue' && args[1] === 'list') {
    output(state.staleIssues ? state.tasks : state.tasks.filter(task => !state.closed.includes(task.number)));
  } else if (args[0] === 'issue' && args[1] === 'view') {
    const closed = state.closed.includes(Number(args[2])) && !state.staleIssues;
    output({ state: closed ? 'CLOSED' : 'OPEN', comments: state.issueComments ?? [] });
  } else if (args[0] === 'issue' && args[1] === 'close') {
    if (state.closeTimeout) {
      state.closeTimeout = false;
      state.issueComments = [{ body: args.at(-1) }];
      process.stderr.write('net/http: TLS handshake timeout');
      exit = 1;
    } else state.closed.push(Number(args[2]));
  } else if (args[0] === 'issue' && args[1] === 'edit') {
    const name = args[args.indexOf('--add-label') + 1];
    if (!(state.labels ?? []).some(label => label.name === name)) throw new Error('label not found');
    state.tasks.find(task => task.number === Number(args[2])).labels.push({ name });
  } else if (args[0] === 'pr' && args[1] === 'list') {
    output(state.pr ? [{ url: 'https://example.test/pr/1' }] : []);
  } else if (args[0] === 'pr' && args[1] === 'create') {
    state.pr = args[args.indexOf('--body') + 1];
  } else if (args[1] === 'comment') {
    if (args.includes('--body-file')) {
      const body = readFileSync(0, 'utf8');
      state.comments ??= []; state.comments.push(body);
    }
    if (state.commentFailure) exit = 1;
  } else if (!(args[0] === 'issue' && args[1] === 'comment')) {
    throw new Error(`Unexpected gh command: ${args}`);
  }
} else if (tool === 'make') {
  const preflight = !state.prompts.length;
  if (preflight) state.preflightChecks = (state.preflightChecks ?? 0) + 1;
  else state.checks++;
  for (let line = 0; line < (state.checkLines ?? 0); line++) process.stdout.write(`CHECK_LINE_${state.checks}_${line}\n`);
  if (process.env.RALPH_AGENT !== '0') throw new Error('External checks must reset RALPH_AGENT');
  if (preflight ? state.preflightRed : state.mode === 'retry' && state.checks === 1 || state.mode === 'red' || state.checks === state.failCheckAt || state.checks <= (state.failChecks ?? 0)) {
    process.stderr.write('EXTERNAL_CHECK_FAILURE\n'); exit = 1;
  }
} else if (tool === 'codex') {
  let prompt = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', data => { prompt += data; });
  process.stdin.on('end', () => {
    process.stdout.write(JSON.stringify({ type: 'turn.completed', usage: state.usage ?? { input_tokens: 10, cached_input_tokens: 2, output_tokens: 3 } }) + '\n');
    if (args.includes('read-only')) {
      state.reviewPrompts ??= [];
      state.reviewPrompts.push(prompt);
      const round = state.reviewPrompts.length;
      process.stdout.write('{"type":"thread.started","thread_id":"review-' + round + '"}\n');
      if (state.reviewFailures > 0) {
        state.reviewFailures--;
        process.stderr.write('REVIEW_FAILURE\n'); save(); process.exitCode = 1; return;
      }
      if (state.mutateReview) writeFileSync(join(process.cwd(), state.mutateReview === 'untracked' ? 'unexpected.txt' : 'result-1.txt'), 'reviewer changed code');
      const report = state.reviews?.[round - 1] ?? { summary: 'Approved', criteria: [], findings: [] };
      writeFileSync(args[args.indexOf('-o') + 1], typeof report === 'string' ? report : JSON.stringify(report));
      save(); return;
    }
    state.prompts.push(prompt);
    const number = Number(prompt.match(/задач[уи] #(\d+)/)[1]);
    const resumeIndex = args.indexOf('resume');
    const resumed = resumeIndex !== -1;
    if (resumed && args.slice(resumeIndex + 1).some(arg => arg.startsWith('--'))) {
      throw new Error('All flags must precede resume');
    }
    const callNumber = state.calls.filter(call => call.tool === 'codex' && !call.args.includes('read-only')).length;
    const threadId = resumed ? args[resumeIndex + 1] : `thread-${number}-${callNumber}`;
    process.stderr.write(`AGENT_LOG_${callNumber}\n`);
    process.stdout.write(JSON.stringify({ type: 'thread.started',
      ...(!state.omitThreadIds && !(state.omitFirstThreadId && callNumber === 1) ? { thread_id: threadId } : {}),
    }) + '\n');
    if (resumed && state.resumeFailures > 0) {
      state.resumeFailures--;
      process.stderr.write('RESUME_FAILURE\n');
      save();
      process.exitCode = 1;
      return;
    }
    const status = state.statuses?.[number - 1] ?? (resumed && state.resumeStatus ? state.resumeStatus
      : state.mode === 'blocked' && number === 1 ? 'blocked' : state.mode === 'failed' ? 'failed' : 'done');
    if (prompt.startsWith('Разреши конфликты')) {
      if (!['unresolved', 'blocked', 'failed'].includes(state.mode)) {
        writeFileSync(join(process.cwd(), 'conflict.txt'), state.mode === 'ours' ? 'issue work\n' : 'issue work\nphase work\n');
      }
    } else if (state.mode !== 'nochange' && !(state.noProgress && callNumber > 1)) {
      appendFileSync(join(process.cwd(), 'docs/ralph/progress.md'), `\nissue-${number}\n`);
      writeFileSync(join(process.cwd(), `result-${number}.txt`), 'implemented\n');
    }
    const report = { status, summary: `Issue ${number}: ${status}`, commit_message: `feat: issue ${number}` };
    writeFileSync(args[args.indexOf('-o') + 1], state.mode === 'invalid' ? '{}' : JSON.stringify(report));
    save();
  });
} else {
  throw new Error(`Unexpected tool: ${tool}`);
}
if (tool !== 'codex') save();
process.exitCode = exit;
