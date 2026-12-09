[CmdletBinding()]
param([string]$NativeDirectory=$PSScriptRoot,[switch]$RunCurrentPeriod)
$ErrorActionPreference='Stop'
$name='TR-Segnali-Rapporto-Email-30min'
$sender=Join-Path $NativeDirectory 'email-portfolio-review.ps1'
$configuration=Join-Path $NativeDirectory 'mobile\private\email-settings.json'
if(!(Test-Path -LiteralPath $sender -PathType Leaf) -or !(Test-Path -LiteralPath $configuration -PathType Leaf)){throw 'Install the sender and its private owner-approved configuration first'}
$cfg=Get-Content -LiteralPath $configuration -Encoding UTF8 -Raw|ConvertFrom-Json
if($cfg.enabled -ne $true -or $cfg.provider -ne 'gmail-web' -or $cfg.sender -notmatch '^[A-Z0-9._%+-]+@gmail\.com$' -or $cfg.sender -ne $cfg.recipient){throw 'Single-recipient Gmail configuration unavailable'}
$homePath=Split-Path -Parent (Split-Path -Parent $NativeDirectory)
$profile=@(Get-CimInstance Win32_UserProfile|Where-Object {!$_.Special -and $_.LocalPath -eq $homePath})
if($profile.Count -ne 1){throw 'Owner profile not identifiable'}
$user=New-ScheduledTaskPrincipal -UserId $profile[0].SID -LogonType Interactive -RunLevel Limited
$exe=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$arguments='-NoProfile -NonInteractive -WindowStyle Hidden -File "'+$sender+'" -NativeDirectory "'+$NativeDirectory+'"'
$action=New-ScheduledTaskAction -Execute $exe -Argument $arguments -WorkingDirectory $NativeDirectory
$now=Get-Date;$first=$now.Date.AddMinutes(30*(1+[Math]::Floor($now.TimeOfDay.TotalMinutes/30)))
$trigger=New-ScheduledTaskTrigger -Once -At $first -RepetitionInterval (New-TimeSpan -Minutes 30)
$settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 8) -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$task=Get-ScheduledTask -TaskName $name -TaskPath '\' -ErrorAction SilentlyContinue
if($task){
 if($task.Actions.Count -ne 1 -or $task.Actions[0].Execute -ne $exe -or $task.Actions[0].Arguments -notlike ('*'+$sender+'*')){throw 'Another task uses the requested name'}
 $task=Set-ScheduledTask -TaskName $name -Action $action -Principal $user -Trigger $trigger -Settings $settings
}else{$task=Register-ScheduledTask -TaskName $name -Action $action -Principal $user -Trigger $trigger -Settings $settings}
if($task.Triggers[0].Repetition.Interval -ne 'PT30M' -or $task.Principal.LogonType -ne 'Interactive' -or $task.Principal.RunLevel -ne 'Limited'){throw 'Scheduled delivery configuration mismatch'}
if($RunCurrentPeriod){Start-ScheduledTask -TaskName $name}
[pscustomobject]@{registered=$true;interval=$task.Triggers[0].Repetition.Interval;runLevel=[string]$task.Principal.RunLevel;next=$first.ToString('o');started=[bool]$RunCurrentPeriod}|ConvertTo-Json -Compress
