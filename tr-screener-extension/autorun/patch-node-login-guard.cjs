const fs=require('node:fs');
function patchGuard(raw) {
let text=raw.toString('utf8');
if(!Buffer.from(text,'utf8').equals(raw))throw Error('Unsupported script encoding');
const watchdogKind=text.includes('function Read-WatchdogPushResult(')?'receipt-aware':(text.includes('[int]$Intervallo = 180')&&text.includes('TotalMinutes -ge 2.5')?'legacy-180s':null);
if(!watchdogKind)throw Error('Unsupported watchdog base; no changes made');
const helper=`function NodeLoginActive($now) {
  $epoch = ([DateTimeOffset]$now).ToUnixTimeMilliseconds()
  try {
    $health = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'session-login-health.json') -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
    $age = $epoch - [double]$health.t
    if ($health.owner -eq 'session-login-watch' -and $health.active -eq $true -and $age -ge 0 -and $age -le 90000) { return $true }
  } catch {}
  $nodeState = Join-Path $PSScriptRoot 'session-login-state.json'
  if (-not (Test-Path -LiteralPath $nodeState)) { return $false }
  try {
    $ns = Get-Content -LiteralPath $nodeState -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
    if ($ns.version -ne 1) { return $true }
    if ($ns.deliveryStatus -in @('pending','uncertain')) { return $true }
    if ($ns.lastAcceptedAt -and ($epoch - [double]$ns.lastAcceptedAt) -lt 7200000) { return $true }
    if ($ns.lastAttemptAt -and ($epoch - [double]$ns.lastAttemptAt) -lt 180000) { return $true }
    return $false
  } catch { return $true }
}
`;
if(text.includes('function NodeLoginActive('))throw Error('Guard already exists; inspect before modifying');
const anchor='function Push($titolo, $testo, $tag) {';
if(text.split(anchor).length!==2)throw Error('Unknown watchdog base');
const condition='if ($login) {';
if(text.split(condition).length!==2)throw Error('Unknown login notification condition');
const newline=text.includes('\r\n')?'\r\n':'\n';
text=text.replace(anchor,helper.replace(/\n/g,newline)+anchor).replace(condition,condition+newline+'    if (NodeLoginActive $now) { return 0 }');
return {bytes:Buffer.from(text,'utf8'),watchdogKind};
}
module.exports={patchGuard};
if(require.main===module){
 const [input,output]=process.argv.slice(2);
 if(!input||!output||input===output)throw Error('Use distinct input/output paths');
 const result=patchGuard(fs.readFileSync(input));
 fs.writeFileSync(output,result.bytes,{flag:'wx'});
 console.log(JSON.stringify({ok:true,watchdogKind:result.watchdogKind}));
}
