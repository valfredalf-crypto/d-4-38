param([Parameter(Mandatory=$true)][string]$WatchdogPath)
$ErrorActionPreference='Stop'
$tokens=$null; $errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile($WatchdogPath,[ref]$tokens,[ref]$errors)
if($errors.Count){throw ('Parser errors: '+($errors.Message -join '; '))}
$needed=@('Read-WatchdogPushResult','Giro','D','Feriale','BorsaAperta')
foreach($name in $needed){
  $node=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
  if(!$node){throw ('Missing function '+$name)}
  Invoke-Expression $node.Extent.Text
}
$script:passed=0
function Assert($condition,$name){if(!$condition){throw ('FAIL: '+$name)};$script:passed++}
function Log($message){}
function NodeLoginActive($now){ return $false }
function Salva($state){}
function Save-LoginAttempt($state){$script:savedPending=($state.loginEsito -eq 'pending');return $script:stateWritable}
function Push($title,$body,$tag){$script:sends++;Assert $script:savedPending 'pending persisted before send';return $script:delivery}
$Prova=$true
$script:stateWritable=$true
$script:delivery=@{accepted=$true;status='accepted_by_push_service';lastHttp=201}
$script:sends=0
$script:savedPending=$false
$start=[datetime]'2026-12-10T08:00:00'
$titles=@('Trade Republic - accesso richiesto')
$s=@{}
$r=Giro $s $start $titles
Assert ($script:sends -eq 1 -and $r -eq 0) 'first detection immediate, before morning reload'
Assert ($s.loginAvviso -eq $start.ToString('o')) 'accepted receipt records accepted time'
$null=Giro $s $start.AddSeconds(30) $titles
Assert ($script:sends -eq 1) 'same episode deduplicated'
$null=Giro $s $start.AddHours(2) $titles
Assert ($script:sends -eq 2) 'existing two-hour reminder preserved'
$script:sends=0;$s=@{};$script:delivery=@{accepted=$false;status='failed';lastHttp=503}
$null=Giro $s $start $titles
Assert (!$s.loginAvviso -and $s.loginEsito -eq 'failed') 'rejection is not accepted'
$null=Giro $s $start.AddSeconds(30) $titles
Assert ($script:sends -eq 1) 'rejected attempt has retry cooldown'
$null=Giro $s $start.AddMinutes(3) $titles
Assert ($script:sends -eq 2) 'explicit rejection can retry after three minutes'
$script:sends=0;$s=@{};$script:delivery=@{accepted=$false;status='uncertain';lastHttp=$null}
$null=Giro $s $start $titles
$null=Giro $s $start.AddHours(3) $titles
Assert ($script:sends -eq 1 -and !$s.loginAvviso) 'ambiguous delivery never automatically duplicated'
$script:sends=0;$s=@{loginDa=$start.ToString('o');loginEsito='pending'}
$null=Giro $s $start.AddHours(3) $titles
Assert ($script:sends -eq 0) 'persisted pending attempt blocks crash duplicate'
$script:sends=0;$s=@{};$script:stateWritable=$false
$null=Giro $s $start $titles
Assert ($script:sends -eq 0 -and !$s.loginAvviso) 'cannot send if receipt cannot be persisted'
$script:stateWritable=$true;$script:delivery=@{accepted=$true;status='accepted_by_push_service';lastHttp=201}
$script:sends=0;$s=@{}
$null=Giro $s ([datetime]'2026-12-12T08:00:00') $titles
Assert ($script:sends -eq 1) 'Saturday notification enabled'
$script:sends=0;$s=@{}
$null=Giro $s ([datetime]'2026-12-13T07:29:30') $titles
Assert ($script:sends -eq 0) 'before window no notification'
$null=Giro $s ([datetime]'2026-12-13T07:30:00') $titles
Assert ($script:sends -eq 1) 'Sunday start-of-window notification'
$script:sends=0;$s=@{}
$null=Giro $s ([datetime]'2026-12-13T23:00:00') $titles
Assert ($script:sends -eq 0) 'window closes at 23'
$a=Read-WatchdogPushResult @('{"status":"accepted_by_push_service","sent":1,"failed":0,"lastHttp":201}') 0
Assert ($a.accepted -eq $true) 'valid service receipt accepted'
$a=Read-WatchdogPushResult @('{"status":"accepted_by_push_service","sent":1,"failed":0,"lastHttp":201}') 1
Assert ($a.accepted -eq $false -and $a.status -eq 'uncertain') 'nonzero exit not accepted'
$a=Read-WatchdogPushResult @('{"status":"failed","sent":0,"failed":1,"lastHttp":503}') 1
Assert ($a.accepted -eq $false -and $a.status -eq 'failed') 'explicit service rejection parsed'
$a=Read-WatchdogPushResult @('broken output') 1
Assert ($a.accepted -eq $false -and $a.status -eq 'uncertain') 'malformed receipt is ambiguous'
$a=Read-WatchdogPushResult @('{"status":"selected_device_not_registered","sent":0}') 1
Assert ($a.accepted -eq $false -and $a.status -eq 'not_sent') 'no target means no transmission'
[pscustomobject]@{ok=$true;assertions=$script:passed;networkUsed=$false;credentialsHandled=$false;desktopTouched=$false}|ConvertTo-Json -Compress
