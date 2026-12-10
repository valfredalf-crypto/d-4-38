param([Parameter(Mandatory=$true)][string]$WatchdogPath)
$ErrorActionPreference='Stop'
$tokens=$null;$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile($WatchdogPath,[ref]$tokens,[ref]$errors)
if($errors.Count){throw 'Watchdog syntax invalid'}
$def=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'NodeLoginActive'},$true)
if(!$def){throw 'Missing Node login guard'}
Invoke-Expression $def.Extent.Text
$now=[datetime]'2026-12-10T09:30:00'
$epoch=([DateTimeOffset]$now).ToUnixTimeMilliseconds()
$script:health=$null;$script:state=$null;$script:exists=$false;$script:passed=0
function Get-Content {param($LiteralPath,[switch]$Raw,$ErrorAction)if($LiteralPath -like '*session-login-health.json'){if(!$script:health){throw 'missing'};return ($script:health|ConvertTo-Json)};if($script:state -eq 'invalid'){return '{broken'};return ($script:state|ConvertTo-Json)}
function Test-Path {param($LiteralPath)return $script:exists}
function Assert($condition,$name){if(!$condition){throw ('FAIL: '+$name)};$script:passed++}
Assert (!(NodeLoginActive $now)) 'no monitor permits original watchdog'
$script:health=@{owner='session-login-watch';active=$true;t=$epoch}
Assert (NodeLoginActive $now) 'fresh heartbeat suppresses duplicate login path'
$script:health.t=$epoch-90001
Assert (!(NodeLoginActive $now)) 'stale heartbeat alone does not suppress'
$script:health.t=$epoch+1
Assert (!(NodeLoginActive $now)) 'future heartbeat invalid'
$script:health=$null;$script:exists=$true;$script:state=@{version=1;deliveryStatus='pending'}
Assert (NodeLoginActive $now) 'crash-pending result prevents duplicate after heartbeat expires'
$script:state=@{version=1;deliveryStatus='uncertain'}
Assert (NodeLoginActive $now) 'uncertain result prevents duplicate'
$script:state=@{version=1;lastAcceptedAt=$epoch-1000}
Assert (NodeLoginActive $now) 'accepted service receipt deduplicated for two hours'
$script:state.lastAcceptedAt=$epoch-7200000
Assert (!(NodeLoginActive $now)) 'accepted receipt reminder threshold preserved'
$script:state=@{version=1;lastAttemptAt=$epoch-1000;deliveryStatus='failed'}
Assert (NodeLoginActive $now) 'known failed attempt cooldown shared'
$script:state='invalid'
Assert (NodeLoginActive $now) 'corrupt node state never resets dedup'
[pscustomobject]@{ok=$true;assertions=$script:passed;networkUsed=$false;credentialsHandled=$false}|ConvertTo-Json -Compress
