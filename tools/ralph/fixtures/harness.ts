import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export function harness(mode = 'done', count = 1, review = false, preflight = false) {
  const source = resolve(dirname(import.meta.filename), '../../..');
  mkdirSync(join(source, 'tmp/ralph-tests'), { recursive: true });
  const directory = mkdtempSync(join(source, 'tmp/ralph-tests/run-'));
  const repo = join(directory, 'repo'), remote = join(directory, 'origin.git'), bin = join(directory, 'bin');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Ralph Test', GIT_AUTHOR_EMAIL: 'ralph@example.test',
    GIT_COMMITTER_NAME: 'Ralph Test', GIT_COMMITTER_EMAIL: 'ralph@example.test',
    RALPH_TEST_STATE: join(directory, 'state.json'), RALPH_TEST_CACHE: join(directory, 'cache'),
    RALPH_TEST_MODCACHE: join(directory, 'module-cache'),
    PATH: `${bin}:${process.env.PATH}`, RALPH_AGENT: '1' };
  for (const path of [repo, bin, env.RALPH_TEST_CACHE, env.RALPH_TEST_MODCACHE]) mkdirSync(path, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '--initial-branch=main');
  git('init', '--bare', '--initial-branch=main', remote);
  git('config', 'commit.gpgsign', 'false');
  cpSync(join(source, 'tools/ralph'), join(repo, 'tools/ralph'), { recursive: true });
  const configPath = join(repo, 'tools/ralph/ralph.config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.maxFixAttempts = 5;
  config.review = { enabled: review, blockingPriorities: [0, 1] };
  writeFileSync(configPath, JSON.stringify(config));
  mkdirSync(join(repo, 'docs/ralph'), { recursive: true });
  writeFileSync(join(repo, 'docs/ralph/progress.md'), '# Progress\n');
  writeFileSync(join(repo, '.gitignore'), '.ralph/\n');
  git('add', '-A'); git('commit', '-m', 'Initial');
  git('remote', 'add', 'origin', remote); git('push', '-u', 'origin', 'main');
  const fixture = readFileSync(join(source, 'tools/ralph/fixtures/commands.cjs'), 'utf8');
  for (const tool of ['gh', 'codex', 'go', 'make']) {
    writeFileSync(join(bin, tool), `#!${process.execPath}\n${fixture}`);
    chmodSync(join(bin, tool), 0o755);
  }
  const tasks = Array.from({ length: count }, (_, index) => ({
    number: index + 1, title: `Title ${index + 1}`, body: '## Зависимости\nнет\n## Body\nFull body', labels: [],
  }));
  writeFileSync(env.RALPH_TEST_STATE, JSON.stringify({ mode, tasks, calls: [], prompts: [], closed: [], checks: 0 }));
  const state = () => JSON.parse(readFileSync(env.RALPH_TEST_STATE, 'utf8'));
  const run = (...args: string[]) => spawnSync(process.execPath, [join(repo, 'tools/ralph/ralph.ts'), '--phase', '2', ...(!preflight ? ['--skip-preflight'] : []), ...args], {
    cwd: repo, env, encoding: 'utf8', timeout: 30000,
  });
  return { directory, repo, env, git, state, run };
}
