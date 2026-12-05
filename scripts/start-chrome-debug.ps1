# Avvia Chrome con remote debugging port 9222 (necessario per aggiorna-portafoglio.js)
# Usa un profilo dedicato (copia del principale) per non interferire con Chrome già aperto.

$port = 9222
$mainProfile = "$env:LOCALAPPDATA\Google\Chrome\User Data"
$debugProfile = "$env:LOCALAPPDATA\Google\Chrome\User Data Debug"
$chrome = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1

if (-not $chrome) { Write-Error "Chrome non trovato"; exit 1 }

# Se è già in ascolto, non fare nulla
try {
    Invoke-RestMethod "http://127.0.0.1:$port/json/version" -TimeoutSec 2 -ErrorAction Stop | Out-Null
    Write-Host "Chrome debug già attivo su porta $port"
    exit 0
} catch {}

$debugDefault = "$debugProfile\Default"
$mainDefault  = "$mainProfile\Default"
New-Item -ItemType Directory -Force -Path $debugDefault | Out-Null

# CRITICO: copia Local State (master key AES per decriptare cookies)
$localState = "$mainProfile\Local State"
if (Test-Path $localState) {
    Copy-Item -Force $localState "$debugProfile\Local State"
    Write-Host "Local State copiato (master key AES cookies)"
}

# Copia Cookies con robocopy /B (backup mode: legge file locked da Chrome)
robocopy $mainDefault $debugDefault "Cookies" /B /NP /NFL /NDL /NJH /NJS 2>$null
# Copia Network\Cookies (robocopy /B per file locked)
$netSrc = Join-Path $mainDefault "Network"
$netDst = Join-Path $debugDefault "Network"
New-Item -ItemType Directory -Force -Path $netDst | Out-Null
robocopy $netSrc $netDst "Cookies" /B /NP /NFL /NDL /NJH /NJS 2>$null
# Copia il resto (non locked)
$filesToCopy = @("Local Storage", "IndexedDB", "Preferences")
foreach ($f in $filesToCopy) {
    $src = Join-Path $mainDefault $f
    $dst = Join-Path $debugDefault $f
    if (Test-Path $src) {
        $dstDir = Split-Path $dst -Parent
        New-Item -ItemType Directory -Force -Path $dstDir | Out-Null
        Copy-Item -Recurse -Force $src $dst 2>$null
    }
}
Write-Host "Cookies copiati con backup mode"

Start-Process $chrome -ArgumentList `
    "--remote-debugging-port=$port",
    "--user-data-dir=`"$debugProfile`"",
    "--no-first-run",
    "--no-default-browser-check",
    "--headless=new",
    "https://app.traderepublic.com/portfolio"
Write-Host "Chrome debug avviato su porta $port con profilo $debugProfile"
