const test=require('node:test');const assert=require('node:assert/strict');
const {patchGuard}=require('../autorun/patch-node-login-guard.cjs');
function fixture(kind){return Buffer.from('\uFEFF# Unicode originale: è · ✅\r\n'+(kind==='legacy'?'param([int]$Intervallo = 180)\r\n# TotalMinutes -ge 2.5':'function Read-WatchdogPushResult($raw, $exitCode) {}')+'\r\nfunction Push($titolo, $testo, $tag) {}\r\nfunction Giro($s,$now,$titoli) {\r\n  if ($login) {\r\n    Push unchanged\r\n  }\r\n}\r\n');}
test('legacy rollback is explicitly recognized and receives only a login guard',()=>{
 const input=fixture('legacy'),result=patchGuard(input);
 assert.equal(result.watchdogKind,'legacy-180s');assert.ok(result.bytes.subarray(0,3).equals(input.subarray(0,3)));
 assert.match(result.bytes.toString(),/# Unicode originale: è · ✅/);assert.match(result.bytes.toString(),/Intervallo = 180/);
 assert.match(result.bytes.toString(),/if \(\$login\) \{\r\n    if \(NodeLoginActive \$now\) \{ return 0 \}/);
 assert.match(result.bytes.toString(),/    Push unchanged/);assert.deepEqual(input,fixture('legacy'));
});
test('receipt-aware watchdog retains receipt functions',()=>{
 const r=patchGuard(fixture('modern'));assert.equal(r.watchdogKind,'receipt-aware');assert.match(r.bytes.toString(),/function Read-WatchdogPushResult\(\$raw, \$exitCode\) \{\}/);
});
test('unknown, already guarded and ambiguous bases are refused',()=>{
 assert.throws(()=>patchGuard(Buffer.from('unknown')),/Unsupported/);
 assert.throws(()=>patchGuard(patchGuard(fixture('legacy')).bytes),/already exists/);
 assert.throws(()=>patchGuard(Buffer.concat([fixture('legacy'),Buffer.from('if ($login) {')])),/Unknown login/);
 assert.throws(()=>patchGuard(Buffer.from([0xff,0xff])),/encoding/);
});
