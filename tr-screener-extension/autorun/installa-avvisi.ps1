# Registra l'host locale degli avvisi portafoglio (native messaging di Chrome) per l'estensione TR Screener.
# Chrome avvia tr-push-host.bat a ogni avviso; la push parte con tr-push.mjs verso l'app TR Segnali.
# Su questo PC Chrome e gestito: la sola chiave utente (HKCU) non basta, serve anche quella di macchina (HKLM, da amministratore).
$dir = $PSScriptRoot
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = "$env:ProgramFiles\nodejs\node.exe" }
[IO.File]::WriteAllText("$dir\tr-push-host.bat", "@echo off`r`n`"$node`" `"%~dp0tr-push-host.mjs`" %*`r`n", (New-Object Text.UTF8Encoding $false))
$m = [ordered]@{ name = 'it.trsort.push'; description = 'Avvisi portafoglio TR Screener (push app TR Segnali)'; path = "$dir\tr-push-host.bat"; type = 'stdio'; allowed_origins = @('chrome-extension://jjmnagmcmonmiajphjplfkhblneficlm/') }
[IO.File]::WriteAllText("$dir\it.trsort.push.json", ($m | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
foreach ($k in 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\it.trsort.push', 'HKLM:\SOFTWARE\Google\Chrome\NativeMessagingHosts\it.trsort.push') {
  try { New-Item -Path $k -Force -ErrorAction Stop | Out-Null; Set-ItemProperty -Path $k -Name '(default)' -Value "$dir\it.trsort.push.json" -ErrorAction Stop; "registrato: $k" }
  catch { "non registrato: $k ($($_.Exception.Message))" }
}
