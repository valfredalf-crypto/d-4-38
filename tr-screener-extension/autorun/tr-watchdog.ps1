# Watchdog app Trade Republic: avvia l'app al login e la riapre se resta chiusa (controllo ogni 90 s).
param([int]$Intervallo = 90)
$mtx = New-Object System.Threading.Mutex($false, 'Local\TRScreenerWatchdog')
if (-not $mtx.WaitOne(0)) { exit }
Add-Type @"
using System;using System.Text;using System.Runtime.InteropServices;
public static class TRW{
 delegate bool EP(IntPtr h,IntPtr l);
 [DllImport("user32.dll")] static extern bool EnumWindows(EP f,IntPtr l);
 [DllImport("user32.dll")] static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
 public static bool Aperta(){bool ok=false;EnumWindows((h,l)=>{if(!IsWindowVisible(h)&&!IsIconic(h))return true;var t=new StringBuilder(512);GetWindowText(h,t,512);var s=t.ToString();
  if(s.StartsWith("Trade Republic")&&!s.Contains(" - Google Chrome")){uint p;GetWindowThreadProcessId(h,out p);try{if(System.Diagnostics.Process.GetProcessById((int)p).ProcessName=="chrome"){ok=true;return false;}}catch{}}return true;},IntPtr.Zero);return ok;}
}
"@
$appId = 'nmigedhdcdbboapkefhmgjmebjcpcodd'
$chrome = @("${env:ProgramFiles}\Google\Chrome\Application", "${env:ProgramFiles(x86)}\Google\Chrome\Application", "$env:LOCALAPPDATA\Google\Chrome\Application") |
  Where-Object { Test-Path (Join-Path $_ 'chrome.exe') } | Select-Object -First 1
$proxy = Join-Path $chrome 'chrome_proxy.exe'; if (-not (Test-Path $proxy)) { $proxy = Join-Path $chrome 'chrome.exe' }
$log = Join-Path $PSScriptRoot 'watchdog.log'
function Log($t) { try { Add-Content $log ("{0:yyyy-MM-dd HH:mm:ss} {1}" -f (Get-Date), $t); if ((Get-Item $log).Length -gt 200KB) { Remove-Item $log } } catch {} }
Log 'watchdog avviato'
while ($true) {
  try {
    if (-not [TRW]::Aperta()) {
      Start-Process $proxy -ArgumentList '--profile-directory=Default', "--app-id=$appId"
      Log 'app non aperta: avviata'
      Start-Sleep 20
    }
  } catch { Log ("errore: " + $_.Exception.Message) }
  Start-Sleep $Intervallo
}
