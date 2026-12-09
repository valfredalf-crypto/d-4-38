[CmdletBinding()]
param([string]$NativeDirectory=$PSScriptRoot)
$ErrorActionPreference='Stop'
$name='TR-Segnali-Verifica-Dataset-30min'
$entry=Join-Path $NativeDirectory 'verifica-dataset.cjs'
if(!(Test-Path -LiteralPath $entry -PathType Leaf) -or !(Test-Path -LiteralPath (Join-Path $NativeDirectory 'dataset-slot.cjs') -PathType Leaf)){throw 'Installa prima il verificatore completo.'}
$review=Get-ScheduledTask -TaskName 'TR-Segnali-Revisione-Portafoglio-30min' -TaskPath '\'
if($review.Principal.LogonType -ne 'Interactive' -or $review.Principal.RunLevel -ne 'Limited'){throw 'Sessione Windows del proprietario non riconosciuta.'}
$node=$review.Actions[0].Execute
if(!(Test-Path -LiteralPath $node -PathType Leaf)){throw 'Node del proprietario non disponibile.'}
$all=@(Get-ScheduledTask | Where-Object {($_.Actions.Arguments -join ' ') -match 'verifica-dataset[.]cjs'} )
if(@($all|Where-Object {$_.TaskName -ne $name -or $_.TaskPath -ne '\'}).Count){throw 'Verificatore già registrato in una diversa attività: verificare prima di duplicarlo.'}
$owner=New-ScheduledTaskPrincipal -UserId $review.Principal.UserId -LogonType Interactive -RunLevel Limited
$action=New-ScheduledTaskAction -Execute $node -Argument ('"'+$entry+'"') -WorkingDirectory $NativeDirectory
$now=Get-Date
$anchor=$now.Date.AddMinutes(6+30*[Math]::Floor(($now.TimeOfDay.TotalMinutes-6)/30))
if($anchor -le $now){$anchor=$anchor.AddMinutes(30)}
$trigger=New-ScheduledTaskTrigger -Once -At $anchor -RepetitionInterval (New-TimeSpan -Minutes 30)
$cfg=New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 20) -MultipleInstances IgnoreNew -RestartCount 2 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable -DontStopIfGoingOnBatteries -AllowStartIfOnBatteries
$cfg.Priority=8
$task=Get-ScheduledTask -TaskName $name -TaskPath '\' -ErrorAction SilentlyContinue
if($task){if($task.Actions.Count -ne 1 -or $task.Actions[0].Execute -ne $node -or $task.Actions[0].Arguments -ne $action.Arguments){throw 'Attività omonima differente.'};$null=Set-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $cfg -Principal $owner}
else{$null=Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $cfg -Principal $owner -Description 'Verifica dataset ed indicatori del PC ogni mezz’ora, con una sola elaborazione per fascia.'}
$final=Get-ScheduledTask -TaskName $name -TaskPath '\';$info=Get-ScheduledTaskInfo -InputObject $final
[pscustomobject]@{name=$name;interval=[string]$final.Triggers[0].Repetition.Interval;multiple=[string]$final.Settings.MultipleInstances;priority=$final.Settings.Priority;next=$info.NextRunTime.ToUniversalTime().ToString('o');runLevel=[string]$final.Principal.RunLevel}|ConvertTo-Json -Compress
