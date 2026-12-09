[CmdletBinding()]
param(
  [string]$NativeDirectory = $PSScriptRoot,
  [switch]$Activate
)
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if ($identity.IsSystem -or $identity.User.Value -eq 'S-1-5-18') { throw 'Eseguire dal profilo utente con Drive e sessione desktop, non SYSTEM.' }
if ((Get-TimeZone).Id -ne 'W. Europe Standard Time') { throw 'Gli orari richiedono il fuso Windows di Roma (W. Europe Standard Time); nessun fuso modificato.' }
$node = (Get-Command node.exe -ErrorAction Stop).Source
$runner = Join-Path $NativeDirectory 'revisione-preferiti.mjs'
if (!(Test-Path -LiteralPath $runner -PathType Leaf)) { throw 'Runner Preferiti mancante.' }
$taskName = 'TR-Segnali-Preferiti-30min'
$description = 'TR Segnali Preferiti v1: ogni giorno 07:30-23:00 Roma; screenshot verificato, classifiche osservate, app e Drive. Nessun ordine.'
$existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existing -and $existing.Description -ne $description) { throw 'Attivita omonima non riconosciuta: nessuna sostituzione.' }
$triggers = @()
for ($i=0; $i -lt 32; $i++) {
  $at = [DateTime]::Today.AddMinutes(450 + 30*$i)
  $triggers += New-ScheduledTaskTrigger -Daily -At $at
}
$action = New-ScheduledTaskAction -Execute $node -Argument ('"' + $runner + '"') -WorkingDirectory $NativeDirectory
$principal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$task = New-ScheduledTask -Action $action -Trigger $triggers -Principal $principal -Settings $settings -Description $description
$task.Settings.Enabled = [bool]$Activate
Register-ScheduledTask -TaskName $taskName -InputObject $task -Force | Out-Null
$check = Get-ScheduledTask -TaskName $taskName
if ($check.Triggers.Count -ne 32 -or $check.Principal.RunLevel -ne 'Limited' -or $check.Principal.LogonType -ne 'Interactive') { throw 'Verifica attivita non superata.' }
[pscustomobject]@{task=$taskName;triggers=$check.Triggers.Count;enabled=$check.Settings.Enabled;user=$check.Principal.UserId;timeZone='Europe/Rome';first='07:30';last='23:00';requiresLoggedInDesktop=$true} | ConvertTo-Json -Compress
