import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

const root = resolve(import.meta.dirname, '..');

function run(target: string, phase: string, failBrowser = false, failAudit = false) {
  mkdirSync(join(root, 'tmp/script-tests'), { recursive: true });
  const directory = mkdtempSync(join(root, 'tmp/script-tests/run-'));
  const log = join(directory, 'commands.log');
  writeFileSync(log, '');
  // Only command routing is under test; the real stack runs in make check/test.
  for (const command of ['docker', 'pnpm']) {
    writeFileSync(join(directory, command), `#!${process.execPath}
const { appendFileSync } = require('node:fs');
const args = process.argv.slice(2);
appendFileSync(process.env.SCRIPT_TEST_LOG, JSON.stringify(args) + '\\n');
if (process.env.SCRIPT_TEST_FAIL_AUDIT === '1' && args.includes('test/container/network-audit.mjs') && args.includes('assert')) process.exit(38);
if (process.env.SCRIPT_TEST_FAIL_BROWSER === '1' && args.includes('test/container/browser.test.mjs')) process.exit(37);
const format = args[args.indexOf('-f') + 1];
if (args[0] === 'inspect') {
  const values = {
    '{{len .NetworkSettings.Networks}}': '1',
    '{{.HostConfig.ReadonlyRootfs}} {{.Config.User}} {{.HostConfig.Memory}} {{.HostConfig.PidsLimit}}': args.at(-1) === 'extractor-browser' ? 'true node 536870912 128' : 'true node 268435456 64',
    '{{.HostConfig.NetworkMode}}': 'none',
    '{{.HostConfig.NanoCpus}}': '500000000',
    '{{.HostConfig.CapDrop}}': '[ALL]',
    '{{.HostConfig.SecurityOpt}}': '[no-new-privileges:true seccomp=profile]',
    '{{.HostConfig.Init}}': 'true',
    '{{len .HostConfig.PortBindings}}': '0',
    '{{range .Mounts}}{{if eq .Destination "/run/readlater"}}{{.Type}} {{.RW}}{{end}}{{end}}': 'volume false',
    '{{range .Mounts}}{{if eq .Destination "/run/browser"}}{{.Type}} {{.RW}}{{end}}{{end}}': 'volume true',
    '{{range .Mounts}}{{if eq .Type "volume"}}volume{{end}}{{end}}': 'volumevolume',
    '{{index .HostConfig.Tmpfs "/data"}}': 'rw',
  };
  console.log(values[format] ?? (format.includes('.Mounts') ? '' : 'test-network'));
} else if (args[0] === 'network') console.log('true');
else if (args.includes('port')) console.log('127.0.0.1:12345');
else if (args.includes('ps')) console.log(args.at(-1));
`, { mode: 0o755 });
  }
  const result = spawnSync('make', [target, `PHASE=${phase}`], {
    cwd: root, encoding: 'utf8', timeout: 30000,
    env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, SCRIPT_TEST_LOG: log, SCRIPT_TEST_FAIL_BROWSER: failBrowser ? '1' : '0', SCRIPT_TEST_FAIL_AUDIT: failAudit ? '1' : '0' },
  });
  const calls: string[][] = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  return { result, calls };
}

test('short deadlines only apply to the disposable deadline suite', () => {
  const { result, calls } = run('test-deadlines', '3');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(calls.some(args => args.join(' ').includes("interval '5 seconds'")));
  assert.equal(calls.filter(args => args.includes('TEST_DEADLINE=5s')).length, 2);
  assert.ok(calls.some(args => args.includes('down') && args.includes('--volumes')));
});

for (const phase of ['1', '2', '3', '4', '99']) {
  test(`make test accepts inherited PHASE=${phase} and keeps API-only checks`, () => {
    const { result, calls } = run('test', phase);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(calls.some(args => args.includes('api-tests')));
    assert.ok(!calls.some(args => args.includes('web') || args.includes('s3-tests')));
    assert.ok(calls.some(args => args.includes('down') && args.includes('--volumes')));
  });

  test(`PHASE=${phase} runs accumulated link-processing checks`, () => {
    const { result, calls } = run('test-link-processing', phase);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(calls.some(args => args.includes('api-tests')));
    assert.equal(calls.filter(args => args.includes('TEST_DEADLINE=60s')).length, 2);
    assert.deepEqual(calls.flatMap(args => args.join(' ').match(/interval '\d+ seconds'/g) ?? []),
      ["interval '60 seconds'", "interval '180 seconds'"]);
    assert.ok(calls.some(args => args.includes('worker-tests')));
    assert.ok(calls.some(args => args.includes('test:e2e')));
    assert.equal(calls.some(args => args.includes('s3-tests')), phase !== '1');
    assert.equal(calls.filter(args => args.includes('test/container/s3-isolation.test.mjs')).length, phase === '1' ? 0 : 2);
    assert.equal(calls.filter(args => args.includes('test/container/browser.test.mjs')).length, Number(phase) >= 3 ? 1 : 0);
    if (Number(phase) >= 3) {
      const browser = calls.findIndex(args => args.includes('extractor-browser') && args.includes('up'));
      assert.deepEqual(calls.slice(browser - 4, browser).map(args => args.slice(-2)), [
        ['restart', 'fetch-source'], ['--wait', 'fetch-source'],
        ['restart', 'fetch-egress'], ['--wait', 'fetch-egress'],
      ]);
    }
    assert.equal(calls.filter(args => args.includes('test/container/network-audit.mjs') && args.includes('assert')).length, Number(phase) >= 3 ? 1 : 0);
    assert.equal(calls.some(args => args.includes('up') && args.includes('--wait') && args.includes('network-audit')),Number(phase) >= 3);
  });
}

test('phase 3 browser failure propagates and still removes the disposable stack', () => {
  const { result, calls } = run('test-link-processing', '3', true);
  assert.notEqual(result.status, 0);
  assert.ok(calls.some(args => args.includes('test/container/browser.test.mjs')));
  assert.ok(calls.some(args => args.includes('down') && args.includes('--volumes') && args.includes('browser')));
});

for (const phase of ['0', '-1', '03', '1.5', 'abc']) {
  test(`invalid PHASE=${phase} fails before starting the stack`, () => {
    const { result, calls } = run('test-link-processing', phase);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /PHASE must be a positive integer/);
    assert.deepEqual(calls, []);
  });
}


test('phase 3 rejects forbidden TCP counters and still cleans up the stack', () => {
  const {result,calls} = run('test-link-processing','3',false,true);
  assert.notEqual(result.status,0);
  assert.ok(calls.some(args=>args.includes('test/container/network-audit.mjs') && args.includes('assert')));
  assert.ok(calls.some(args=>args.includes('down') && args.includes('--volumes')));
});
