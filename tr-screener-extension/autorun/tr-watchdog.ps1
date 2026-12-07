# Watchdog app Trade Republic (attivita pianificata "TR Screener - Autorun app", al login di Windows).
# - riapre l'app se resta chiusa (controllo ogni 90 s)
# - lun-ven alle 7:25 porta l'app in primo piano e la ricarica (se la sessione e scaduta compare l'accesso)
# - legge lo stato scritto dall'estensione nel titolo della finestra e manda notifiche al telefono (app TR Segnali):
#   "serve l'accesso", "TR Screener attivo" dopo l'accesso o all'apertura della borsa, "indicatori fermi"
# Prova senza notifiche vere: -Prova -Titoli 'Trade Republic · accesso richiesto' -Ora '2026-12-07 08:00'
param([int]$Intervallo = 90, [switch]$Prova, [string[]]$Titoli, [string]$Ora)

if (-not $Prova) {
  $mtx = New-Object System.Threading.Mutex($false, 'Local\TRScreenerWatchdog')
  if (-not $mtx.WaitOne(0)) { exit }
}
Add-Type @"
using System;using System.Text;using System.Collections.Generic;using System.Runtime.InteropServices;
public static class TRW{
 delegate bool EP(IntPtr h,IntPtr l);
 [DllImport("user32.dll")] static extern bool EnumWindows(EP f,IntPtr l);
 [DllImport("user32.dll")] static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
 [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h,int c);
 [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] static extern void keybd_event(byte k,byte s,uint f,UIntPtr e);
 public static List<IntPtr> H = new List<IntPtr>();
 public static List<string> Titoli(){var r=new List<string>();H.Clear();EnumWindows((h,l)=>{if(!IsWindowVisible(h)&&!IsIconic(h))return true;var t=new StringBuilder(512);GetWindowText(h,t,512);var s=t.ToString();
  if(s.StartsWith("Trade Republic")&&!s.Contains(" - Google Chrome")){uint p;GetWindowThreadProcessId(h,out p);try{if(System.Diagnostics.Process.GetProcessById((int)p).ProcessName=="chrome"){r.Add(s);H.Add(h);}}catch{}}return true;},IntPtr.Zero);return r;}
 public static bool Primo(bool ricarica){if(H.Count==0)return false;var h=H[0];if(IsIconic(h))ShowWindow(h,9);keybd_event(0x12,0,0,UIntPtr.Zero);bool ok=SetForegroundWindow(h);keybd_event(0x12,0,2,UIntPtr.Zero);
  if(ok&&ricarica){System.Threading.Thread.Sleep(500);keybd_event(0x74,0,0,UIntPtr.Zero);keybd_event(0x74,0,2,UIntPtr.Zero);}return ok;}
}
"@

$appId = 'nmigedhdcdbboapkefhmgjmebjcpcodd'
$chrome = @("${env:ProgramFiles}\Google\Chrome\Application", "${env:ProgramFiles(x86)}\Google\Chrome\Application", "$env:LOCALAPPDATA\Google\Chrome\Application") |
  Where-Object { Test-Path (Join-Path $_ 'chrome.exe') } | Select-Object -First 1
$proxy = Join-Path $chrome 'chrome_proxy.exe'; if (-not (Test-Path $proxy)) { $proxy = Join-Path $chrome 'chrome.exe' }
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = @("$env:ProgramFiles\nodejs\node.exe", "$env:LOCALAPPDATA\Programs\nodejs\node.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1 }
$log = Join-Path $PSScriptRoot 'watchdog.log'
$statoFile = Join-Path $PSScriptRoot 'stato.json'

function Log($t) { if ($Prova) { Write-Host $t; return }; try { Add-Content $log ("{0:yyyy-MM-dd HH:mm:ss} {1}" -f (Get-Date), $t) -Encoding utf8; if ((Get-Item $log).Length -gt 300KB) { Remove-Item $log } } catch {} }
function Push($titolo, $testo, $tag) {
  if ($Prova) { Log "PUSH (prova, non spedita) [$tag] $titolo | $testo"; return }
  if (-not $node) { Log 'push non spedita: node non trovato'; return }
  try { $r = & $node (Join-Path $PSScriptRoot 'tr-push.mjs') $titolo $testo $tag 2>&1; Log "push [$tag] $titolo -> $($r -join ' ')" } catch { Log "push errore: $($_.Exception.Message)" }
}
function Feriale($t) { $t.DayOfWeek -ne 'Saturday' -and $t.DayOfWeek -ne 'Sunday' }
function BorsaAperta($t) { (Feriale $t) -and $t.TimeOfDay -ge [TimeSpan]'07:30' -and $t.TimeOfDay -lt [TimeSpan]'23:00' }
function Carica() { try { $o = Get-Content $statoFile -Raw | ConvertFrom-Json; $h = @{}; $o.PSObject.Properties | ForEach-Object { $h[$_.Name] = $_.Value }; $h } catch { @{} } }
function Salva($s) { if (-not $Prova) { try { $s | ConvertTo-Json | Set-Content $statoFile -Encoding utf8 } catch {} } }
function D($v) { if ($v) { [datetime]$v } else { $null } }

function Giro($s, $now, $titoli) {
  $oggi = $now.ToString('yyyy-MM-dd')
  if (-not $titoli -or $titoli.Count -eq 0) {
    # primo avvio (Chrome chiuso): riapre la sessione precedente con tutte le schede e i gruppi, poi controlla l'app
    if (-not $script:ripristino -and -not $Prova -and -not (Get-Process chrome -ErrorAction SilentlyContinue)) {
      $script:ripristino = $true
      Start-Process (Join-Path $chrome 'chrome.exe') -ArgumentList '--profile-directory=Default', '--restore-last-session'
      Log 'Chrome chiuso: riaperta la sessione precedente (schede e gruppi)'
      return 25
    }
    $script:ripristino = $true
    if (-not $Prova) { Start-Process $proxy -ArgumentList '--profile-directory=Default', "--app-id=$appId" }
    Log 'app non aperta: avviata'
    if ((Feriale $now) -and $now.TimeOfDay -ge [TimeSpan]'07:25') { $s.apertura = $oggi }
    return 20
  }
  # apertura del mattino: primo piano e ricarica (lun-ven dalle 7:25, una volta al giorno)
  if ((Feriale $now) -and $now.TimeOfDay -ge [TimeSpan]'07:25' -and $now.TimeOfDay -lt [TimeSpan]'12:00' -and $s.apertura -ne $oggi) {
    $ok = if ($Prova) { $true } else { [TRW]::Primo($true) }
    Log "apertura del mattino: app in primo piano e ricaricata ($ok)"
    $s.apertura = $oggi
    return 30
  }
  $login = @($titoli | Where-Object { $_ -match 'accesso richiesto' }).Count -gt 0
  if ($login) {
    if (-not $s.loginDa) { $s.loginDa = $now.ToString('o'); Log 'pagina di accesso rilevata' }
    elseif (($now - (D $s.loginDa)).TotalMinutes -ge 2.5 -and (Feriale $now) -and $now.Hour -ge 7 -and $now.Hour -lt 23 -and
            (-not $s.loginAvviso -or ($now - (D $s.loginAvviso)).TotalHours -ge 2)) {
      Push "🔐 Trade Republic: serve l'accesso" "Apri l'app Trade Republic sul PC e conferma l'accesso dalla notifica sul telefono. Poi gli indicatori ripartono da soli." 'tr-accesso'
      $s.loginAvviso = $now.ToString('o')
    }
    return 0
  }
  $eraLogin = [bool]$s.loginDa
  $s.loginDa = $null
  $m = $null
  foreach ($t in $titoli) { if ($t -match 'aggiornato (\d\d):(\d\d) \S (\d+)/(\d+)') { $m = $Matches; break } }
  if (-not $m) { return 0 }
  $ult = $now.Date.AddHours([int]$m[1]).AddMinutes([int]$m[2]); if ($ult -gt $now.AddMinutes(1)) { $ult = $ult.AddDays(-1) }
  $eta = ($now - $ult).TotalMinutes; $fr = [int]$m[3]; $tot = [int]$m[4]
  $aperta = BorsaAperta $now
  $buoni = $tot -gt 0 -and $fr -ge [math]::Ceiling($tot * 0.8) -and (-not $aperta -or $eta -le 30)
  $hm = $ult.ToString('HH:mm')
  if ($buoni -and ($s.loginAvviso -or $eraLogin -or ($aperta -and $now.TimeOfDay -ge [TimeSpan]'07:25' -and $s.ok -ne $oggi))) {
    $perche = if ($s.loginAvviso -or $eraLogin) { 'Accesso fatto' } else { 'Borsa aperta' }
    Push '✅ TR Screener attivo' "${perche}: indicatori aggiornati alle $hm ($fr di $tot strumenti). Ricalcolo automatico ogni 20 minuti a borsa aperta." 'tr-ok'
    $s.ok = $oggi; $s.loginAvviso = $null; $s.fermi = $null
  } elseif ($aperta -and $now.TimeOfDay -ge [TimeSpan]'08:00' -and $eta -gt 45 -and (-not $s.fermi -or ($now - (D $s.fermi)).TotalHours -ge 2)) {
    Push '⚠️ TR Screener: indicatori fermi' "Ultimo aggiornamento alle $hm ($fr di $tot strumenti aggiornati). Controlla l'app Trade Republic sul PC." 'tr-fermi'
    $s.fermi = $now.ToString('o')
  }
  return 0
}

if ($Prova) {
  $s = @{}
  $now = if ($Ora) { [datetime]$Ora } else { Get-Date }
  foreach ($t in @($Titoli)) {
    $r = Giro $s $now @($t)
    Log ("  [{0:ddd HH:mm}] '{1}' -> {2}" -f $now, $t, (($s.GetEnumerator() | Sort-Object Name | ForEach-Object { "$($_.Name)=$($_.Value)" }) -join ', '))
    $now = $now.AddMinutes(3)
  }
  exit
}

Log 'watchdog avviato'
while ($true) {
  $extra = 0
  try {
    $s = Carica
    $extra = Giro $s (Get-Date) ([TRW]::Titoli())
    Salva $s
  } catch { Log ("errore: " + $_.Exception.Message) }
  Start-Sleep ($Intervallo + $extra)
}
