# Reinstalla l'app desktop Trade Republic con l'estensione "Trade Republic Screener Sort"
# (ordinamento, filtri, performance 1S-5A, netto atteso 3M/6M/1A/3A/5A, schede Azioni/ETF selezionati, autorun
#  che apre solo l'app desktop). Le schede dello Screener sono salvate nel conto Trade Republic,
#  le impostazioni dell'estensione nell'account Google di Chrome.
# Uso: doppio clic su "Installa TR Screener.bat".

param([switch]$Silent)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms

$src     = Join-Path $PSScriptRoot 'extension'
$dest    = Join-Path $env:USERPROFILE 'Documents\TR-Sort-Extension'
$chromeProfile = 'Default'
$url     = 'https://app.traderepublic.com/'
$appId   = 'nmigedhdcdbboapkefhmgjmebjcpcodd'   # id della PWA Trade Republic in Chrome
$userData = Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'

function Say($t) { Write-Host "  $t" }
Write-Host ''
Write-Host '== Installazione Trade Republic + Screener Sort (v5.1) ==' -ForegroundColor Cyan

# 1. Chrome
$chrome = @(
  "${env:ProgramFiles}\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $chrome) {
  [System.Windows.Forms.MessageBox]::Show('Google Chrome non trovato. Installa Chrome e rilancia.', 'TR Screener') | Out-Null
  exit 1
}
Say "Chrome: $chrome"

# 2. File dell'estensione
if (-not (Test-Path (Join-Path $src 'manifest.json'))) { throw "Cartella estensione mancante: $src" }
New-Item -ItemType Directory -Force $dest | Out-Null
Copy-Item (Join-Path $src '*') $dest -Recurse -Force
$ver = (Get-Content (Join-Path $dest 'manifest.json') -Raw | ConvertFrom-Json).version
Say "Estensione v$ver copiata in $dest"

# 3. Collegamento sul desktop
$desktop = [Environment]::GetFolderPath('Desktop')
$lnkPath = Join-Path $desktop 'Trade Republic.lnk'
$pwaDir  = Join-Path $userData "$chromeProfile\Web Applications\_crx_$appId"
$ws = New-Object -ComObject WScript.Shell
$lnk = $ws.CreateShortcut($lnkPath)
if (Test-Path $pwaDir) {
  $proxy = Join-Path (Split-Path $chrome) 'chrome_proxy.exe'
  $lnk.TargetPath = $(if (Test-Path $proxy) { $proxy } else { $chrome })
  $lnk.Arguments  = "--profile-directory=$chromeProfile --app-id=$appId"
  $ico = Join-Path $pwaDir 'Trade Republic.ico'
  if (Test-Path $ico) { $lnk.IconLocation = "$ico,0" }
  Say 'App Trade Republic (PWA) gia installata: collegamento aggiornato'
} else {
  $lnk.TargetPath = $chrome
  $lnk.Arguments  = "--profile-directory=$chromeProfile --app=$url"
  $lnk.IconLocation = "$chrome,0"
  Say 'Collegamento "Trade Republic" creato (finestra app di Chrome)'
}
$lnk.WorkingDirectory = Split-Path $chrome
$lnk.Save()

# 3b. Autorun: apre l'app al login di Windows e la riapre se resta chiusa (controllo ogni 3 minuti)
$auto = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'TR-Screener-Autorun'
New-Item -ItemType Directory -Force $auto | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'autorun\*') $auto -Force
$me  = "$env:USERDOMAIN\$env:USERNAME"
$act = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument ("--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"" + (Join-Path $auto 'tr-watchdog.ps1') + "`"")
$trg = New-ScheduledTaskTrigger -AtLogOn -User $me; $trg.Delay = 'PT20S'
$set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
$pr  = New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName 'TR Screener - Autorun app' -Action $act -Trigger $trg -Settings $set -Principal $pr -Force | Out-Null
Stop-ScheduledTask -TaskName 'TR Screener - Autorun app' -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*tr-watchdog*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Sleep 2
Start-ScheduledTask -TaskName 'TR Screener - Autorun app'
Say 'Autorun attivo: al login apre solo l''app desktop Trade Republic e la riapre entro 3 minuti se chiusa'

# 3c. Avvisi sul telefono: collegamento locale di Chrome (la chiave di macchina chiede la conferma amministratore)
$avvisi = Join-Path $auto 'installa-avvisi.ps1'
$hk = 'HKLM:\SOFTWARE\Google\Chrome\NativeMessagingHosts\it.trsort.push'
$gia = (Get-ItemProperty $hk -ErrorAction SilentlyContinue).'(default)' -eq (Join-Path $auto 'it.trsort.push.json')
& $avvisi | Out-Null
if (-not $gia -and -not $Silent) {
  try { Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$avvisi`"" }
  catch { Say 'Avvisi sul telefono: conferma amministratore annullata' }
}
Say 'Avvisi sul telefono: collegamento di Chrome configurato (servono Node.js e la cartella tr-montecarlo-live)'

# 4. Estensione gia registrata in Chrome?
$registered = $false
$secPref = Join-Path $userData "$chromeProfile\Secure Preferences"
if (Test-Path $secPref) {
  try {
    $sp = Get-Content $secPref -Raw | ConvertFrom-Json
    foreach ($p in $sp.extensions.settings.PSObject.Properties) {
      if ($p.Value.path -and ((Resolve-Path $p.Value.path -ErrorAction SilentlyContinue).Path -eq (Resolve-Path $dest).Path)) { $registered = $true }
    }
  } catch { }
}

if ($registered) {
  Say 'Estensione gia caricata in Chrome: verra aggiornata al prossimo riavvio di Chrome.'
  $msg = "Installazione completata (estensione v$ver).`n`nChiudi tutte le finestre di Chrome e riapri l'app 'Trade Republic' dal desktop per usare la nuova versione."
  if (-not $Silent) { [System.Windows.Forms.MessageBox]::Show($msg, 'TR Screener') | Out-Null } else { Write-Host $msg }
} else {
  Set-Clipboard -Value $dest
  if (-not $Silent) { Start-Process $chrome -ArgumentList "--profile-directory=$chromeProfile", 'chrome://extensions/' }
  $msg = "Ultimo passaggio in Chrome (Chrome non permette di farlo in automatico):`n`n" +
         "1. In alto a destra attiva 'Modalita sviluppatore'.`n" +
         "2. Clicca 'Carica estensione non pacchettizzata'.`n" +
         "3. Nella barra del percorso incolla (Ctrl+V) e premi Invio, poi 'Seleziona cartella':`n   $dest`n`n" +
         "Il percorso e gia stato copiato negli appunti.`n" +
         "Poi apri 'Trade Republic' dal desktop e accedi."
  if (-not $Silent) { [System.Windows.Forms.MessageBox]::Show($msg, 'TR Screener') | Out-Null } else { Write-Host $msg }
}
Write-Host '== Fatto ==' -ForegroundColor Green





