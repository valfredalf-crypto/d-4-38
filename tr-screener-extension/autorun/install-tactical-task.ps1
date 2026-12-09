[CmdletBinding()]
param(
    [ValidateSet('Status','Install')]
    [string]$Mode = 'Status',
    [string]$NativeDirectory = 'C:\Users\utente\Documents\TR-Screener-Autorun'
)
$ErrorActionPreference = 'Stop'
$taskName = 'TR-Segnali-Tattici-1min'
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$entry = Join-Path $NativeDirectory 'tactical-cycle.mjs'
$arguments = '"' + $entry + '" --notify'
$task = Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction SilentlyContinue
if ($task) {
    $actions = @($task.Actions)
    if ($actions.Count -ne 1 -or $actions[0].Execute -ne $node -or $actions[0].Arguments -ne $arguments) {
        throw 'Esiste una diversa attività con questo nome'
    }
}
if ($Mode -eq 'Install') {
    foreach ($file in @($node, $entry, (Join-Path $NativeDirectory 'collect-market.mjs'),
                (Join-Path $NativeDirectory 'tactical-account-venues.mjs'), (Join-Path $NativeDirectory 'tactical-model.mjs'), (Join-Path $NativeDirectory 'tactical-monitor.mjs'),
                (Join-Path $NativeDirectory 'tactical-products.json'), (Join-Path $NativeDirectory 'tr-push.mjs'))) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "File richiesto assente: $file" }
    }
    # Run user-owned application code with the account that owns the app's profile.
    $parent = Split-Path -Parent (Split-Path -Parent $NativeDirectory)
    $localProfile = @(Get-CimInstance Win32_UserProfile | Where-Object { !$_.Special -and $_.LocalPath -eq $parent })
    if ($localProfile.Count -ne 1) { throw 'Profilo del proprietario non identificabile' }
    $principal = New-ScheduledTaskPrincipal -UserId $localProfile[0].SID -LogonType Interactive -RunLevel Limited
    $action = New-ScheduledTaskAction -Execute $node -Argument $arguments -WorkingDirectory $NativeDirectory
    $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 2) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    $definition = New-ScheduledTask -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'TR Segnali. Raccoglie prezzi Trade Republic di ETF a leva e verifica i segnali a 1–3 sedute.'
    if (!$task) {
        Register-ScheduledTask -TaskName $taskName -TaskPath '\' -InputObject $definition | Out-Null
    } elseif ($task.Triggers[0].Repetition.Interval -ne 'PT1M' -or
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
    $result.lastResult = $info.LastTaskResult
    $result.lastRunUtc = if($info.LastRunTime.Year -gt 2000) { $info.LastRunTime.ToUniversalTime().ToString('o') } else { $null }
    $result.nextRunUtc = if($info.NextRunTime.Year -gt 2000) { $info.NextRunTime.ToUniversalTime().ToString('o') } else { $null }
}
$result | ConvertTo-Json -Compress
