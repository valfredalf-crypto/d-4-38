[CmdletBinding()]
param(
    [ValidateSet('Status','Install')]
    [string]$Mode = 'Status',
    [ValidateSet('Tactical','Balanced','Review','Crypto')]
    [string]$Workload = 'Tactical',
    [string]$NativeDirectory = 'C:\Users\utente\Documents\TR-Screener-Autorun'
)
$ErrorActionPreference = 'Stop'
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$intervalMinutes = 1
$starts = (Get-Date).AddMinutes(1)
if ($Workload -eq 'Crypto') {
    $taskName = 'TR-Segnali-Crypto-1min'
    $entry = Join-Path $NativeDirectory 'crypto-tactical-cycle.mjs'
    $arguments = '"' + $entry + '" --notify'
    $dependencies = @('crypto-collect-market.mjs', 'observed-crypto-monitor.mjs', 'collect-market.mjs', 'tactical-account-venues.mjs', 'observed-leverage-monitor.mjs', 'tr-push.mjs')
    $deadline = New-TimeSpan -Seconds 55
    $description = 'TR Segnali. Verifica quotazioni crypto nella sede Trade Republic autenticata e segnala solo movimenti osservati.'
} elseif ($Workload -eq 'Review') {
    $taskName = 'TR-Segnali-Revisione-Portafoglio-30min'
    $entry = Join-Path $NativeDirectory 'revisione-portafoglio.mjs'
    $arguments = '"' + $entry + '"'
    $dependencies = @('balanced-candidates.mjs', 'balanced-holdings.mjs', 'portfolio-review-push.mjs', 'review-market-context.mjs', 'rivaluta-alternative.mjs', 'screener-reference.mjs')
    $deadline = New-TimeSpan -Minutes 3
    $description = 'TR Segnali. Rivede le posizioni ogni mezz''ora e invia la revisione del periodo al dispositivo associato.'
    $intervalMinutes = 30
    $now = Get-Date
    $starts = $now.Date.AddMinutes(30 * (1 + [math]::Floor($now.TimeOfDay.TotalMinutes / 30)))
} elseif ($Workload -eq 'Balanced') {
    $taskName = 'TR-Segnali-Candidati-Bilanciati-1min'
    $entry = Join-Path $NativeDirectory 'balanced-candidates.mjs'
    $arguments = '"' + $entry + '" --refresh'
    $dependencies = @('collect-market.mjs', 'tactical-account-venues.mjs', 'balanced-holdings.mjs', 'algsto-model.cjs')
    $deadline = New-TimeSpan -Seconds 55
    $description = 'TR Segnali. Aggiorna i prezzi e le stime di azioni ed ETF delle schede selezione 2.'
} else {
    $taskName = 'TR-Segnali-Tattici-1min'
    $entry = Join-Path $NativeDirectory 'tactical-cycle.mjs'
    $arguments = '"' + $entry + '" --notify'
    $dependencies = @('collect-market.mjs', 'tactical-account-venues.mjs', 'tactical-model.mjs', 'tactical-monitor.mjs', 'tactical-products.json', 'observed-leverage-monitor.mjs', 'tr-push.mjs')
    $deadline = New-TimeSpan -Minutes 2
    $description = 'TR Segnali. Raccoglie prezzi Trade Republic di ETF a leva e verifica i segnali a 1-3 sedute.'
}
$task = Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction SilentlyContinue
if ($task) {
    $actions = @($task.Actions)
    if ($actions.Count -ne 1 -or $actions[0].Execute -ne $node -or $actions[0].Arguments -ne $arguments) {
        throw 'Esiste una diversa attività con questo nome'
    }
}
if ($Mode -eq 'Install') {
    $requiredFiles = @($node, $entry) + @($dependencies | ForEach-Object { Join-Path $NativeDirectory $_ })
    foreach ($file in $requiredFiles) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "File richiesto assente: $file" }
    }
    # Run user-owned application code with the account that owns the app's profile.
    $parent = Split-Path -Parent (Split-Path -Parent $NativeDirectory)
    $localProfile = @(Get-CimInstance Win32_UserProfile | Where-Object { !$_.Special -and $_.LocalPath -eq $parent })
    if ($localProfile.Count -ne 1) { throw 'Profilo del proprietario non identificabile' }
    $principal = New-ScheduledTaskPrincipal -UserId $localProfile[0].SID -LogonType Interactive -RunLevel Limited
    $action = New-ScheduledTaskAction -Execute $node -Argument $arguments -WorkingDirectory $NativeDirectory
    $trigger = New-ScheduledTaskTrigger -Once -At $starts -RepetitionInterval (New-TimeSpan -Minutes $intervalMinutes)
    $retry = @{}
    if ($Workload -eq 'Review') {
        $retry = @{ RestartCount = 2; RestartInterval = New-TimeSpan -Minutes 1 }
    }
    $settings = New-ScheduledTaskSettingsSet @retry -MultipleInstances IgnoreNew -StartWhenAvailable -ExecutionTimeLimit $deadline -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    $definition = New-ScheduledTask -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description $description
    if (!$task) {
        Register-ScheduledTask -TaskName $taskName -TaskPath '\' -InputObject $definition | Out-Null
    } elseif ($task.Triggers[0].Repetition.Interval -ne ('PT' + $intervalMinutes + 'M') -or
              ($Workload -eq 'Review' -and ([datetime]$task.Triggers[0].StartBoundary).Minute % 30 -ne 0) -or
              ($Workload -eq 'Review' -and ($task.Settings.RestartCount -ne 2 -or [string]$task.Settings.RestartInterval -ne 'PT1M')) -or
              [string]$task.Settings.MultipleInstances -ne 'IgnoreNew' -or
              [string]$task.Principal.RunLevel -ne 'Limited' -or
              [string]$task.Principal.LogonType -ne 'Interactive' -or
              !$task.Settings.Enabled -or !$task.Triggers[0].Enabled) {
        Register-ScheduledTask -TaskName $taskName -TaskPath '\' -InputObject $definition -Force | Out-Null
    }
    $task = Get-ScheduledTask -TaskName $taskName -TaskPath '\'
}
$result = [ordered]@{task=$taskName; exists=[bool]$task}
if ($task) {
    $info = Get-ScheduledTaskInfo -TaskName $taskName -TaskPath '\'
    $result.enabled = $task.Settings.Enabled
    $result.state = [string]$task.State
    $result.logon = [string]$task.Principal.LogonType
    $result.runLevel = [string]$task.Principal.RunLevel
    $result.interval = $task.Triggers[0].Repetition.Interval
    $result.multipleInstances = [string]$task.Settings.MultipleInstances
    $result.timeout = $task.Settings.ExecutionTimeLimit
    $result.restartCount = $task.Settings.RestartCount
    $result.restartInterval = $task.Settings.RestartInterval
    $result.lastResult = $info.LastTaskResult
    $result.lastRunUtc = if($info.LastRunTime.Year -gt 2000) { $info.LastRunTime.ToUniversalTime().ToString('o') } else { $null }
    $result.nextRunUtc = if($info.NextRunTime.Year -gt 2000) { $info.NextRunTime.ToUniversalTime().ToString('o') } else { $null }
}
$result | ConvertTo-Json -Compress
