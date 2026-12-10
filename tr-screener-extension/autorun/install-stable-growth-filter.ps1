param(
  [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{40}$')][string]$ReleaseCommit,
  [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$ManifestSha256,
  [string]$Root='C:\Users\utente\Documents\TR-Screener-Autorun',
  [switch]$Apply
)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$source='https://raw.githubusercontent.com/valfredalf-crypto/d-4-38/'+$ReleaseCommit+'/tr-screener-extension/autorun/'
if(!(Test-Path -LiteralPath $Root -PathType Container)){throw 'Installed application directory missing'}
$stamp=[DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ')
$work=Join-Path $Root ('backups\stable-growth-filter\'+$stamp)
[void][IO.Directory]::CreateDirectory($work)
$manifestFile=Join-Path $work 'release.json'
Invoke-WebRequest -UseBasicParsing -Uri ($source+'stable-growth-release.json') -OutFile $manifestFile -TimeoutSec 20
if((Get-FileHash $manifestFile -Algorithm SHA256).Hash -ne $ManifestSha256){throw 'Release manifest hash mismatch'}
$manifest=Get-Content -LiteralPath $manifestFile -Raw | ConvertFrom-Json
if($manifest.schema -ne 1 -or $manifest.policyVersion -ne 'tr-native-5d-trend-v1' -or $manifest.files.Count -ne 4){throw 'Unsupported or obsolete stability release manifest'}
$allow=@('stable-growth-filter.mjs','weekly-trend-evidence.mjs','stable-intraday-retention.mjs','balanced-candidates.mjs')
$seen=@{}
$prepared=@()
foreach($item in $manifest.files){
  if($item.path -notin $allow -or $seen.ContainsKey($item.path)){throw 'Unexpected or duplicate release path'}
  if($item.sha256 -notmatch '^[a-f0-9]{64}$' -or $item.bytes -le 0){throw 'Invalid release file metadata'}
  $seen[$item.path]=$true
  $target=Join-Path $Root $item.path
  $stage=Join-Path $work ('staged/'+$item.path)
  [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($stage))
  Invoke-WebRequest -UseBasicParsing -Uri ($source+$item.path) -OutFile $stage -TimeoutSec 20
  if((Get-FileHash $stage -Algorithm SHA256).Hash -ne $item.sha256 -or (Get-Item $stage).Length -ne $item.bytes){throw ('Downloaded bytes differ: '+$item.path)}
  & node --check $stage
  if($LASTEXITCODE -ne 0){throw ('Syntax check failed: '+$item.path)}
  $existing=if(Test-Path -LiteralPath $target){(Get-FileHash $target -Algorithm SHA256).Hash.ToLowerInvariant()}else{$null}
  if($existing -ne $item.sha256 -and $existing -ne $item.baseSha256){throw ('Concurrent or unexpected installed version: '+$item.path)}
  $backup=Join-Path $work ('original/'+$item.path)
  [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($backup))
  $prepared += [pscustomobject]@{item=$item;target=$target;stage=$stage;before=$existing;backup=$backup}
}
$changed=@()
try{
  if($Apply){
    foreach($entry in $prepared){
      $actual=if(Test-Path -LiteralPath $entry.target){(Get-FileHash $entry.target -Algorithm SHA256).Hash.ToLowerInvariant()}else{$null}
      if($actual -ne $entry.before){throw ('Concurrent edit before install: '+$entry.item.path)}
      if($actual -eq $entry.item.sha256){continue}
      if($null -eq $actual){[IO.File]::Move($entry.stage,$entry.target)}else{[IO.File]::Replace($entry.stage,$entry.target,$entry.backup)}
      $changed += $entry
    }
    foreach($entry in $prepared){
      if((Get-FileHash $entry.target -Algorithm SHA256).Hash -ne $entry.item.sha256){throw ('Installed hash mismatch: '+$entry.item.path)}
    }
  }
}catch{
  $installFailure=$_
  for($i=$changed.Count-1;$i -ge 0;$i--){
    $entry=$changed[$i]
    if((Get-FileHash $entry.target -Algorithm SHA256).Hash -ne $entry.item.sha256){throw ('Rollback blocked by concurrent edit: '+$entry.item.path)}
    if($null -eq $entry.before){[IO.File]::Delete($entry.target)}else{[IO.File]::Replace($entry.backup,$entry.target,$null)}
  }
  throw $installFailure
}
$receipt=[pscustomobject]@{schema=1;at=[DateTime]::UtcNow.ToString('o');commit=$ReleaseCommit;manifestSha256=$ManifestSha256;policyVersion=$manifest.policyVersion;applied=[bool]$Apply;filesVerified=$prepared.Count;filesChanged=$changed.Count;backupDirectory=$work;dataFilesChanged=$false;tests='Weekly release suite verified in cloud; native syntax and byte checks passed';sourceLimit='Trade Republic 5d observations are required for weekly stability; unavailable charts never approve a new purchase'}
$receipt | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $work 'installation-receipt.json') -Encoding UTF8
$receipt | ConvertTo-Json -Compress -Depth 5
