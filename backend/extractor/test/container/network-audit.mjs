import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { connect, isIPv4 } from 'node:net';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export function auditTargets(env) {
  const targets = [
    ['api',env.AUDIT_API_IP,8080], ['database',env.AUDIT_DB_IP,5432],
    ['metadata','169.254.169.254',80], ['metadata','169.254.169.254',443],
    ['metadata','100.100.100.200',80], ['metadata','100.100.100.200',443],
    ['source',env.AUDIT_SOURCE_IP,8080],
  ];
  for (const [,host] of targets) assert.ok(isIPv4(host ?? ''),'audit requires concrete IPv4 addresses');
  return targets;
}

export function countPacket(line, targets, counts) {
  if (line === '') return; // tcpdump prints a trailing blank line on SIGINT.
  const destination = /> (\d+\.\d+\.\d+\.\d+)\.(\d+):/.exec(line);
  assert.ok(destination,'unrecognized capture output');
  const target = targets.find(([,host,port])=>host===destination[1] && port===Number(destination[2]));
  assert.ok(target,'capture escaped its destination filter');
  counts[target[0]]++;
}

export function assertAudit(result) {
  assert.deepEqual({api:result.api,database:result.database,metadata:result.metadata,dropped:result.dropped},
    {api:0,database:0,metadata:0,dropped:0});
  assert.ok(result.source >= 2,'capture must observe calibration and real allowed traffic');
  assert.equal(result.received,result.captured,'capture stopped with unread packets');
  assert.equal(result.captured,result.api+result.database+result.metadata+result.source,'every captured packet must be counted');
}

async function main() {
  if (process.argv[2] === 'assert') {
    process.kill(1,'SIGUSR2');
    for (let count=0;count<100 && !existsSync('/tmp/audit-result.json');count++) await delay(50);
    const result = JSON.parse(readFileSync('/tmp/audit-result.json','utf8'));
    assertAudit(result);
    process.stdout.write(JSON.stringify(result)+'\n');
    return;
  }
  const targets = auditTargets(process.env);
  const counts = {api:0,database:0,metadata:0,source:0};
  const destinations = targets.map(([,host,port])=>`(dst host ${host} and dst port ${port})`).join(' or ');
  // Keep the capture UID equal to its supervisor; SETGID permits tcpdump's initgroups.
  const capture = spawn('tcpdump',['--immediate-mode','-Z','root','-i','any','-p','-nn','-t','-l','tcp[tcpflags] & (tcp-syn|tcp-ack) = tcp-syn and ('+destinations+')']);
  const keepAlive = setInterval(()=>{},60000);
  let diagnostics = '';
  let stopping = false;
  const startup = setTimeout(()=>{capture.kill('SIGTERM');process.exitCode=1;},10000);
  capture.once('error',()=>{clearTimeout(startup);process.exitCode=1;});
  createInterface({input:capture.stdout}).on('line',line=>{
    countPacket(line,targets,counts);
    if (counts.source >= 1) {
      clearTimeout(startup);
      writeFileSync('/tmp/audit-ready','ready');
    }
  });
  capture.stderr.on('data',chunk=>{
    diagnostics += chunk;
    if (diagnostics.includes('listening on') && !existsSync('/tmp/audit-calibrated')) {
      writeFileSync('/tmp/audit-calibrated','started');
      // A real SYN verifies that a live capture cannot silently report all zeros.
      const socket = connect({host:process.env.AUDIT_SOURCE_IP,port:8080});
      socket.setTimeout(2000,()=>socket.destroy());
      socket.once('connect',()=>socket.end());
      socket.once('error',()=>{capture.kill('SIGTERM');process.exitCode=1;});
    }
  });
  process.once('SIGUSR2',()=>{stopping=true;capture.kill('SIGINT');});
  process.once('SIGTERM',()=>{clearInterval(keepAlive);capture.kill('SIGTERM');});
  capture.once('close',code=>{
    clearTimeout(startup);
    const dropped = diagnostics.match(/(\d+) packets? dropped by kernel/);
    const captured = diagnostics.match(/(\d+) packets? captured/);
    const received = diagnostics.match(/(\d+) packets? received by filter/);
    if (!stopping || code !== 0 || !dropped || !captured || !received) {clearInterval(keepAlive);process.exitCode=1;return;}
    writeFileSync('/tmp/audit-result.json',JSON.stringify({...counts,dropped:Number(dropped[1]),captured:Number(captured[1]),received:Number(received[1])}));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
