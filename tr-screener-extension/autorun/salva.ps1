# Salva tutto il TR Screener: copia in repo e Drive, userscript iPhone, installer .exe e zip.
# Uso: powershell -NoProfile -ExecutionPolicy Bypass -File salva.ps1   (poi git commit/push in d-4-38)
# Gira ogni 30 minuti: se le copie sono gia identiche non fa nulla (-Forza rifa tutto).
# Non copia mai chiavi push, iscrizioni, registri o dati del portafoglio.
param([switch]$Forza)
$ErrorActionPreference = 'Stop'
$registro = Join-Path $PSScriptRoot 'salva.log'
function Annota($testo) {
  $righe = @(); if (Test-Path -LiteralPath $registro) { $righe = @(Get-Content -LiteralPath $registro -Tail 200) }
  Set-Content -LiteralPath $registro -Value ($righe + ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  ' + $testo))
}
trap { Annota "ERRORE: $_"; break }
$docs = [Environment]::GetFolderPath('MyDocuments')
$ext  = Join-Path $docs 'TR-Sort-Extension'
$ar   = $PSScriptRoot
$repo = Join-Path $docs 'GitHub\d-4-38\tr-screener-extension'
$D    = 'G:\Il mio Drive\TR Screener App'
$utf8 = New-Object Text.UTF8Encoding $false

# mai salvare nel backup un codice con errori di sintassi (lavoro a meta)
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = "$env:ProgramFiles\nodejs\node.exe" }
if (Test-Path $node) {
  foreach ($f in 'content.js', 'bridge.js', 'bg.js') { & $node --check (Join-Path $ext $f); if ($LASTEXITCODE -ne 0) { throw "errore di sintassi in ${f}: salvataggio annullato" } }
}
if (-not (Test-Path -LiteralPath $D)) { throw "Google Drive non disponibile: $D" }

# un file svuotato o troncato non deve mai cancellare la copia buona
foreach ($f in 'content.js', 'bridge.js', 'bg.js', 'manifest.json') {
  $copia = Join-Path $D "extension\$f"
  if ((Test-Path -LiteralPath $copia) -and (Get-Item -LiteralPath (Join-Path $ext $f)).Length -lt 0.6 * (Get-Item -LiteralPath $copia).Length) {
    throw "$f molto piu piccolo della copia salvata: salvataggio annullato (se e voluto, cancella la copia in $D\extension)"
  }
}

# prove automatiche (solo su Drive; i file *run.cjs sono generati al momento)
$prove = @(Get-ChildItem -LiteralPath (Join-Path $ar 'prove') -Filter '*.cjs' -ErrorAction SilentlyContinue | Where-Object { $_.Name -notlike '*run.cjs' })

# niente di nuovo: tutte le copie sono identiche agli originali
$coppie = @(
  foreach ($f in 'content.js', 'manifest.json', 'bridge.js', 'bg.js') { , @((Join-Path $ext $f), (Join-Path $repo $f)); , @((Join-Path $ext $f), (Join-Path $D "extension\$f")) }
  foreach ($f in 'tr-push.mjs', 'tr-watchdog.ps1', 'tr-push-host.mjs', 'tr-esterni.mjs', 'installa-avvisi.ps1', 'registra-portafoglio.mjs', 'salva.ps1') { , @((Join-Path $ar $f), (Join-Path $repo "autorun\$f")); , @((Join-Path $ar $f), (Join-Path $D "autorun\$f")) }
  foreach ($f in 'installa.ps1', 'Installa TR Screener.bat', 'LEGGIMI.txt', 'Apri su iPhone.html', 'Apri Trade Republic.html') { , @((Join-Path $D $f), (Join-Path $repo "installer\$f")) }
  foreach ($f in $prove) { , @($f.FullName, (Join-Path $D "prove\$($f.Name)")) }
)
$diversi = @($coppie | Where-Object { -not (Test-Path -LiteralPath $_[1]) -or (Get-FileHash -LiteralPath $_[0]).Hash -ne (Get-FileHash -LiteralPath $_[1]).Hash })
$mancanti = @((Join-Path $repo 'ios\tr-screener.user.js'), (Join-Path $D 'tr-screener.user.js'), (Join-Path $D 'Installa TR Screener.exe'), 'G:\Il mio Drive\TR Screener App v5.1.zip' | Where-Object { -not (Test-Path -LiteralPath $_) })
if (-not $Forza -and $diversi.Count -eq 0 -and $mancanti.Count -eq 0) { Annota 'nessuna modifica'; 'nessuna modifica dall''ultimo salvataggio'; exit 0 }

foreach ($dir in @($repo, (Join-Path $D 'extension'))) {
  New-Item -ItemType Directory -Force $dir | Out-Null
  foreach ($f in 'content.js', 'manifest.json', 'bridge.js', 'bg.js') { Copy-Item (Join-Path $ext $f) (Join-Path $dir $f) -Force }
}
foreach ($dir in @((Join-Path $repo 'autorun'), (Join-Path $D 'autorun'))) {
  New-Item -ItemType Directory -Force $dir | Out-Null
  foreach ($f in 'tr-push.mjs', 'tr-watchdog.ps1', 'tr-push-host.mjs', 'tr-esterni.mjs', 'installa-avvisi.ps1', 'registra-portafoglio.mjs', 'salva.ps1') { Copy-Item (Join-Path $ar $f) (Join-Path $dir $f) -Force }
}
New-Item -ItemType Directory -Force (Join-Path $D 'prove') | Out-Null
foreach ($f in $prove) { Copy-Item -LiteralPath $f.FullName (Join-Path $D "prove\$($f.Name)") -Force }
$inst = Join-Path $repo 'installer'
New-Item -ItemType Directory -Force $inst | Out-Null
foreach ($f in 'installa.ps1', 'Installa TR Screener.bat', 'LEGGIMI.txt', 'Apri su iPhone.html', 'Apri Trade Republic.html') { Copy-Item -LiteralPath (Join-Path $D $f) (Join-Path $inst $f) -Force }

# userscript iPhone: stessa intestazione, versione nuova solo se il codice e cambiato
$usPath = Join-Path $repo 'ios\tr-screener.user.js'
$old = [IO.File]::ReadAllText($usPath).Replace("`r`n", "`n")
$mark = '// ==/UserScript=='
$cut = $old.IndexOf($mark) + $mark.Length
$head = $old.Substring(0, $cut)
$code = [IO.File]::ReadAllText((Join-Path $ext 'content.js')).Replace("`r`n", "`n")
if ($old.Substring($cut).Trim() -ne $code.Trim()) { $head = $head -replace '(// @version\s+)\S+', ('${1}5.1.' + (Get-Date -Format 'yyyyMMddHHmm')) }
[IO.File]::WriteAllText($usPath, $head + "`n`n" + $code, $utf8)
Copy-Item $usPath (Join-Path $D 'tr-screener.user.js') -Force
# iPhone (utente 8/12/2026): a ogni aggiornamento lo userscript va anche nella cartella «User scripts» di iCloud Drive,
# quella che l'app Userscripts su iPhone legge da File
$ic = Join-Path $env:USERPROFILE 'iCloudDrive\User scripts'
try {
  if (-not (Test-Path -LiteralPath $ic)) { New-Item -ItemType Directory -Path $ic -Force | Out-Null }
  Copy-Item $usPath (Join-Path $ic 'tr-screener.user.js') -Force
  Copy-Item -LiteralPath (Join-Path $D 'Apri Trade Republic.html') (Join-Path $ic 'Apri Trade Republic.html') -Force
  "userscript copiato in iCloud Drive\User scripts"
} catch { Write-Warning "iCloud Drive non disponibile, userscript non copiato su iPhone: $($_.Exception.Message)" }

# installer a file unico (.exe autoestraente di Windows)
$work = Join-Path $env:TEMP 'trexe'
if (Test-Path $work) { Remove-Item $work -Recurse -Force }
$pk = Join-Path $work 'pacchetto'
$src = Join-Path $work 'src'
New-Item -ItemType Directory -Force $pk, $src, (Join-Path $pk 'extension'), (Join-Path $pk 'autorun') | Out-Null
Copy-Item (Join-Path $D 'extension\*') (Join-Path $pk 'extension') -Force
Copy-Item (Join-Path $D 'autorun\*') (Join-Path $pk 'autorun') -Force
Copy-Item (Join-Path $D 'installa.ps1'), (Join-Path $D 'LEGGIMI.txt') $pk -Force
Compress-Archive -Path (Join-Path $pk '*') -DestinationPath (Join-Path $src 'pacchetto.zip') -Force
[IO.File]::WriteAllText((Join-Path $src 'avvia.cmd'), @'
@echo off
title Installazione Trade Republic Screener
powershell -NoProfile -ExecutionPolicy Bypass -Command "$d = Join-Path $env:TEMP 'TRScreenerSetup'; if (Test-Path $d) { Remove-Item $d -Recurse -Force }; Expand-Archive -LiteralPath '%~dp0pacchetto.zip' -DestinationPath $d -Force; & (Join-Path $d 'installa.ps1')"
if errorlevel 1 pause
'@.Replace("`r`n", "`n").Replace("`n", "`r`n"), [Text.Encoding]::ASCII)
$exe = Join-Path $work 'InstallaTRScreener.exe'
$sed = @"
[Version]
Class=IEXPRESS
SEDVersion=3
[Options]
PackagePurpose=InstallApp
ShowInstallProgramWindow=0
HideExtractAnimation=1
UseLongFileName=1
InsideCompressed=0
CAB_FixedSize=0
CAB_ResvCodeSigning=0
RebootMode=N
InstallPrompt=%InstallPrompt%
DisplayLicense=%DisplayLicense%
FinishMessage=%FinishMessage%
TargetName=%TargetName%
FriendlyName=%FriendlyName%
AppLaunched=%AppLaunched%
PostInstallCmd=%PostInstallCmd%
AdminQuietInstCmd=%AdminQuietInstCmd%
UserQuietInstCmd=%UserQuietInstCmd%
SourceFiles=SourceFiles
[Strings]
InstallPrompt=
DisplayLicense=
FinishMessage=
TargetName=$exe
FriendlyName=Installa TR Screener
AppLaunched=cmd.exe /c avvia.cmd
PostInstallCmd=<None>
AdminQuietInstCmd=
UserQuietInstCmd=
FILE0="avvia.cmd"
FILE1="pacchetto.zip"
[SourceFiles]
SourceFiles0=$src\
[SourceFiles0]
%FILE0%=
%FILE1%=
"@
$sedPath = Join-Path $work 'tr.sed'
[IO.File]::WriteAllText($sedPath, $sed.Replace("`r`n", "`n").Replace("`n", "`r`n"), [Text.Encoding]::ASCII)
$p = Start-Process "$env:SystemRoot\System32\iexpress.exe" -ArgumentList '/N', '/Q', $sedPath -PassThru
if (-not $p.WaitForExit(120000)) { $p.Kill(); throw 'iexpress non ha finito' }
if (-not (Test-Path $exe)) { throw 'installer .exe non creato' }
Copy-Item $exe (Join-Path $D 'Installa TR Screener.exe') -Force

# zip di tutta la cartella Drive (senza zip, exe e registri delle verifiche)
$tz = Join-Path $env:TEMP 'trzip'
if (Test-Path $tz) { Remove-Item $tz -Recurse -Force }
New-Item -ItemType Directory -Force $tz | Out-Null
Get-ChildItem -LiteralPath $D | Where-Object { $_.Extension -notin '.zip', '.exe' -and $_.Name -ne 'verifiche' } | ForEach-Object { Copy-Item -LiteralPath $_.FullName $tz -Recurse -Force }
Compress-Archive -Path (Join-Path $tz '*') -DestinationPath 'G:\Il mio Drive\TR Screener App v5.1.zip' -Force
Annota "salvato ($($diversi.Count) file cambiati)"
'salvato: repo, Drive, userscript, installer .exe e zip'
