param([ValidateSet('Prepare','Install')][string]$Mode='Prepare', [string]$RuntimeRoot='C:/Users/utente/Documents/TR-Screener-Autorun', [string]$PackageRoot=(Split-Path $PSScriptRoot -Parent))
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=$RuntimeRoot.Replace('\','/').TrimEnd('/')
$stage=Join-Path $r 'session-login-install'
[IO.Directory]::CreateDirectory($stage)|Out-Null
$node='C:/Program Files/nodejs/node.exe'
$oldName='TR Screener - Autorun app';$newName='TR-Segnali-Session-Login-30sec'
if(!(Test-Path -LiteralPath $node -PathType Leaf)){throw 'Local Node executable missing'}
$source=(Join-Path $r 'tr-watchdog.ps1').Replace('\','/');$candidate=Join-Path $stage 'guarded-watchdog.ps1'
if($Mode -eq 'Prepare'){
  if(Test-Path -LiteralPath $candidate){throw 'Candidate already exists: inspect prior preparation'}
  $base=(Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash
  $patchInfo=& $node (Join-Path $PackageRoot 'autorun/patch-node-login-guard.cjs') $source $candidate
  if($LASTEXITCODE -ne 0){throw 'Watchdog guard patch failed'}
  $patch=$patchInfo|ConvertFrom-Json
  if($patch.watchdogKind -eq 'legacy-180s'){'LEGACY_WATCHDOG_DETECTED: guard only; original behavior retained'}
  & $node --check (Join-Path $PackageRoot 'autorun/session-login-watch.mjs')
  if($LASTEXITCODE -ne 0){throw 'Node syntax test failed'}
  & $node --test (Join-Path $PackageRoot 'tests/session-login-watch.test.mjs')
  if($LASTEXITCODE -ne 0){throw 'Node monitor tests failed'}
  if($patch.watchdogKind -eq 'receipt-aware'){
  & powershell.exe -NoProfile -NonInteractive -File (Join-Path $PackageRoot 'tests/watchdog-login.test.ps1') -WatchdogPath $candidate
  if($LASTEXITCODE -ne 0){throw 'Watchdog login regression failed'}
  }
  & powershell.exe -NoProfile -NonInteractive -File (Join-Path $PackageRoot 'tests/watchdog-node-guard.test.ps1') -WatchdogPath $candidate
  if($LASTEXITCODE -ne 0){throw 'Watchdog coordination tests failed'}
  $ready=@{watchdogKind=$patch.watchdogKind;packageRoot=$PackageRoot;testedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();baseSHA256=$base;monitorSHA256=(Get-FileHash (Join-Path $PackageRoot 'autorun/session-login-watch.mjs') -Algorithm SHA256).Hash;watchdogSHA256=(Get-FileHash $candidate -Algorithm SHA256).Hash}
  $ready|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $stage 'ready.json') -Encoding UTF8
  'PREPARED_AND_TESTED';exit
}
$ready=Get-Content -LiteralPath (Join-Path $stage 'ready.json') -Raw|ConvertFrom-Json
if($ready.packageRoot -ne $PackageRoot){throw 'Package differs from prepared package'}
if((Get-FileHash $source -Algorithm SHA256).Hash -ne $ready.baseSHA256){throw 'Watchdog changed since preparation'}
if((Get-FileHash (Join-Path $PackageRoot 'autorun/session-login-watch.mjs') -Algorithm SHA256).Hash -ne $ready.monitorSHA256){throw 'Monitor changed since tests'}
if((Get-FileHash $candidate -Algorithm SHA256).Hash -ne $ready.watchdogSHA256){throw 'Watchdog candidate changed since tests'}
if(Get-ScheduledTask -TaskName $newName -ErrorAction SilentlyContinue){throw 'Monitor task already exists; inspect instead of duplicate install'}
$runtime=(Join-Path $r 'session-login-watch.mjs').Replace('\','/')
if(Test-Path -LiteralPath $runtime){throw 'Monitor runtime already exists; inspect before replacing'}
$old=Get-ScheduledTask -TaskName $oldName
if($old.Principal.LogonType -ne 'Interactive'){throw 'Original task is not an interactive-user task'}
$backup=Join-Path $stage ('backup-'+(Get-Date -Format 'yyyyMMdd-HHmmss'))
[IO.Directory]::CreateDirectory($backup)|Out-Null
Copy-Item -LiteralPath $source -Destination (Join-Path $backup 'tr-watchdog.ps1.before')
Export-ScheduledTask -TaskName $oldName|Set-Content -LiteralPath (Join-Path $backup 'original-task.xml') -Encoding Unicode
$began=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();$registered=$false;$installed=$false
try {
  Stop-ScheduledTask -TaskName $oldName
  $exact='(?i)-File\s+"?'+[regex]::Escape($source)+'(?:"|\s|$)'
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -and ($_.CommandLine.Replace('\','/') -match $exact) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop }
  if((Get-FileHash $source -Algorithm SHA256).Hash -ne $ready.baseSHA256){throw 'Watchdog changed during installation; candidate not applied'}
  Copy-Item -LiteralPath $candidate -Destination ($source+'.session-node.tmp')
  Move-Item -LiteralPath ($source+'.session-node.tmp') -Destination $source -Force
  Copy-Item -LiteralPath (Join-Path $PackageRoot 'autorun/session-login-watch.mjs') -Destination ($runtime+'.tmp')
  Move-Item -LiteralPath ($runtime+'.tmp') -Destination $runtime
  $installed=$true
  $action=New-ScheduledTaskAction -Execute 'C:/Windows/System32/conhost.exe' -Argument ('--headless "'+$node+'" "'+$runtime+'"') -WorkingDirectory $r
  $trigger=New-ScheduledTaskTrigger -AtLogOn -User $old.Principal.UserId
  $principal=New-ScheduledTaskPrincipal -UserId $old.Principal.UserId -LogonType Interactive -RunLevel Limited
  $settings=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $newName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Avviso accesso TR da stato locale fresco. Nessun login automatico o gestione credenziali.'|Out-Null
  $registered=$true;Start-ScheduledTask -TaskName $newName
  $health=$null
  for($i=0;$i -lt 12;$i++){
    Start-Sleep -Seconds 1
    try{$h=Get-Content -LiteralPath (Join-Path $r 'session-login-health.json') -Raw|ConvertFrom-Json;if($h.owner -eq 'session-login-watch' -and $h.active -eq $true -and $h.startedAt -ge $began){$health=$h;break}}catch{}
  }
  if(!$health){throw 'No verified first heartbeat from new monitor'}
  $process=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$health.pid)
  if(!$process -or $process.Name -ne 'node.exe' -or $process.SessionId -eq 0){throw 'Monitor is not in the interactive user session'}
  Start-ScheduledTask -TaskName $oldName
  @{installedAt=$began;firstHeartbeat=$health;pid=$health.pid;sessionId=$process.SessionId;backup=$backup;task=$newName;automaticLogin=$false}|ConvertTo-Json -Depth 5|Set-Content -LiteralPath (Join-Path $stage 'install-receipt.json') -Encoding UTF8
  Get-Content -LiteralPath (Join-Path $stage 'install-receipt.json') -Raw
} catch {
  $failure=$_.Exception.Message
  if($registered){Stop-ScheduledTask -TaskName $newName -ErrorAction SilentlyContinue;Unregister-ScheduledTask -TaskName $newName -Confirm:$false -ErrorAction SilentlyContinue}
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Replace('\','/').Contains($runtime) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  $attempt=$null;try{$attempt=Get-Content -LiteralPath (Join-Path $r 'session-login-state.json') -Raw|ConvertFrom-Json}catch{}
  if(!$attempt.lastAttemptAt){Copy-Item -LiteralPath (Join-Path $backup 'tr-watchdog.ps1.before') -Destination $source -Force}
  # If an actual push was attempted, retain its receipt and guard against duplicates.
  if($installed -and (Test-Path -LiteralPath $runtime)){Move-Item -LiteralPath $runtime -Destination (Join-Path $backup 'session-login-watch.failed.mjs')}
  Start-ScheduledTask -TaskName $oldName -ErrorAction SilentlyContinue
  throw ('Monitor installation failed: '+$failure)
}
