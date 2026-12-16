import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditTargets, countPacket, assertAudit } from './container/network-audit.mjs';

test('network audit counts actual destination ports and refuses missing targets or uncalibrated capture',()=>{
  const targets = auditTargets({AUDIT_API_IP:'10.0.0.2',AUDIT_DB_IP:'10.0.0.3',AUDIT_SOURCE_IP:'10.1.0.2'});
  const counts = {api:0,database:0,metadata:0,source:0};
  for (const destination of ['10.0.0.2.8080','10.0.0.3.5432','169.254.169.254.80','100.100.100.200.443','10.1.0.2.8080']) {
    countPacket(`IP 10.1.0.3.50000 > ${destination}: Flags [S], seq 1, win 64240, length 0`,targets,counts);
  }
  countPacket('',targets,counts);
  assert.deepEqual(counts,{api:1,database:1,metadata:2,source:1});
  assert.throws(()=>assertAudit({...counts,dropped:0}));
  assert.throws(()=>auditTargets({}));
  assert.throws(()=>countPacket('unknown',targets,counts));
  assert.throws(()=>countPacket('IP 10.1.0.3.50000 > 10.0.0.2.80: Flags [S]',targets,counts));
  assert.throws(()=>assertAudit({api:0,database:0,metadata:0,source:0,dropped:0}));
  assert.throws(()=>assertAudit({api:0,database:0,metadata:0,source:2,dropped:1}));
  assert.throws(()=>assertAudit({api:0,database:0,metadata:0,source:2,dropped:0,captured:2,received:3}));
  assert.throws(()=>assertAudit({api:0,database:0,metadata:0,source:2,dropped:0,captured:3,received:3}));
  assertAudit({api:0,database:0,metadata:0,source:2,dropped:0,captured:2,received:2});
});
