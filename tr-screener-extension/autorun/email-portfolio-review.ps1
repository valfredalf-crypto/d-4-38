[CmdletBinding()]
param([string]$NativeDirectory=$PSScriptRoot,[string]$ReportName,[switch]$AdoptPreparedDraft,[string]$RecoveryLink,[string]$ExpectedReportSHA256)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$element=[Windows.Automation.AutomationElement]
$tree=[Windows.Automation.TreeScope]
$kind=[Windows.Automation.ControlType]
$vp=[Windows.Automation.ValuePattern]::Pattern
$invoke=[Windows.Automation.InvokePattern]::Pattern
$utf8=New-Object Text.UTF8Encoding($false)
$private=Join-Path $NativeDirectory 'mobile\private'
$out=Join-Path $private 'email-reports'
$reports=Join-Path $private 'revisioni-portafoglio'
$cfg=Get-Content (Join-Path $private 'email-settings.json') -Encoding UTF8 -Raw | ConvertFrom-Json
if($cfg.enabled -ne $true -or $cfg.provider -ne 'gmail-web' -or $cfg.sender -notmatch '^[A-Z0-9._%+-]+@gmail\.com$' -or $cfg.recipient -ne $cfg.sender){throw 'Private Gmail configuration unavailable'}
[IO.Directory]::CreateDirectory($out)|Out-Null
$tick=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
if($ReportName -and $ReportName -match '^report(?:-cinque-durate)?-pc-(\d{13})\.txt$'){
 $reportTick=[int64]$Matches[1]
 if($reportTick -gt $tick -or $tick-$reportTick -gt 1800000){throw 'Immediate report timestamp outside allowed interval'}
 $tick=$reportTick
}
$slot=$tick-($tick%1800000)
$slotTime=[DateTimeOffset]::FromUnixTimeMilliseconds($slot)
$slotId=$slotTime.UtcDateTime.ToString('yyyyMMddTHHmmZ')
$state=Join-Path $out ($slotId+'.json')
$lockFile=Join-Path $out ($slotId+'.lock')
$lock=$null
$transport=$null
$phase='before_send'
function SaveState($status,$detail){
 $record=[ordered]@{slotAt=$slot;status=$status;detail=$detail;report=$script:chosen;sha256=$script:digest;subject=$script:subject;updatedAt=[DateTimeOffset]::UtcNow.ToString('o')}
 if($script:recoveredFrom){$record['recoveredFromReport']=$script:recoveredFrom;$record['recoveredFromSHA256']=$script:recoveredFromSHA;$record['bodySHA256']=$script:bodyHash}
 $temp=$state+'.'+[guid]::NewGuid().ToString('N')+'.tmp'
 [IO.File]::WriteAllText($temp,($record|ConvertTo-Json -Compress),$utf8)
 if([IO.File]::Exists($state)){[IO.File]::Replace($temp,$state,$state+'.previous',$true)}else{[IO.File]::Move($temp,$state)}
}
function Cond($prop,$v){New-Object Windows.Automation.PropertyCondition($prop,$v)}
function Named($base,$name){$base.FindFirst($tree::Descendants,(Cond $element::NameProperty $name))}
function OfType($base,$type){$base.FindAll($tree::Descendants,(Cond $element::ControlTypeProperty $type))}
function Val($node){$node.GetCurrentPattern($vp).Current.Value}
function Norm([string]$s){
 # Gmail's accessible editor collapses visual indentation in otherwise identical lines.
 # Preserve every line, word, amount and punctuation mark during the readback.
 $lines=(($s -replace "\r\n?","`n").TrimEnd([char]10)).Split([char]10)
 return (($lines|ForEach-Object {($_ -replace '[^\S\r\n]+',' ').Trim()}) -join "`n")
}
function MailWindow {
 $all=$element::RootElement.FindAll($tree::Children,[Windows.Automation.Condition]::TrueCondition)
 $matches=@($all|Where-Object {$_.Current.ClassName -match 'Chrome_WidgetWin' -and $_.Current.Name -like ('*'+$cfg.sender+'*Gmail')})
 if($matches.Count -gt 1){throw 'Multiple Gmail app windows'}
 if($matches.Count -eq 1){return $matches[0]}
}
function GetWindow {
 $w=MailWindow
 if(!$w){
  $chrome=@("$env:ProgramFiles\Google\Chrome\Application\chrome.exe","${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe")|Where-Object {Test-Path -LiteralPath $_}|Select-Object -First 1
  if(!$chrome){throw 'Chrome unavailable'}
  $url='https://mail.google.com/mail/?authuser='+[uri]::EscapeDataString($cfg.sender)
  Start-Process -FilePath $chrome -ArgumentList @('--profile-directory=Default',"--app=$url")|Out-Null
 }
 for($i=0;$i -lt 15;$i++){
  if(!$w){$w=MailWindow}
  if($w){
   $origin=$false
   foreach($name in @('Barra degli indirizzi e di ricerca','Address and search bar')){
    $box=Named $w $name
    if($box -and (Val $box) -match '^(https://)?mail\.google\.com(/|$)'){$origin=$true;break}
   }
   if(!$origin){foreach($doc in (OfType $w $kind::Document)){try{if((Val $doc) -match '^https://mail\.google\.com/'){$origin=$true;break}}catch{}}}
   $verified=@((OfType $w $kind::Button)|Where-Object {$_.Current.Name -match '^(Account Google|Google Account)' -and $_.Current.Name -like ('*'+$cfg.sender+'*')})
   if($origin -and $verified.Count -eq 1){return $w}
  }
  Start-Sleep -Milliseconds 900
 }
 throw 'Gmail origin or sender account unconfirmed'
}
function BlankCompose($dialog) {
 $sub=Named $dialog 'Oggetto';$body=Named $dialog 'Corpo del messaggio';$to=Named $dialog 'Destinatari diretti'
 if(!$sub -or !$body -or !$to){return $false}
 try{
  if(![string]::IsNullOrWhiteSpace((Val $sub)) -or ![string]::IsNullOrWhiteSpace((Val $body)) -or ![string]::IsNullOrWhiteSpace((Val $to))){return $false}
  foreach($node in $dialog.FindAll($tree::Descendants,[Windows.Automation.Condition]::TrueCondition)){
   $label=$node.Current.Name
   if($label -match '[^\s@]+@[^\s@]+\.[^\s@]+' -or $label -match '^(Rimuovi allegato|Remove attachment|Rimuovi destinatario|Remove recipient)'){return $false}
   if($node.Current.ClassName -match '(^| )(vR|dL)( |$)'){return $false}
  }
  return $true
 }catch{return $false}
}
function Compose($w){
 $dialogs=@(OfType $w $kind::Window)
 $prepared=@($dialogs|Where-Object {$s=Named $_ 'Oggetto';$s -and (Val $s) -ceq $script:subject})
 if($prepared.Count -gt 1){throw 'Multiple drafts for the same review'}
 if($prepared.Count -eq 1){return $prepared[0]}
 # Gmail can reuse its existing empty dialog when the Compose control is invoked.
 $empty=@($dialogs|Where-Object {BlankCompose $_})
 if($empty.Count -eq 1){return $empty[0]}
 $prev=@($dialogs|ForEach-Object {($_.GetRuntimeId() -join '-')})
 $new=Named $w 'Scrivi';if(!$new){$new=Named $w 'Compose'}
 if(!$new){throw 'Compose control unavailable'}
 $new.GetCurrentPattern($invoke).Invoke()
 for($i=0;$i -lt 12;$i++){
  $fresh=@((OfType $w $kind::Window)|Where-Object {($_.GetRuntimeId() -join '-') -notin $prev -and (BlankCompose $_)})
  if($fresh.Count -eq 1){return $fresh[0]}
  Start-Sleep -Milliseconds 250
 }
 throw 'New compose dialog unavailable'
}
function PickReport {
 if($ReportName){
  if($ReportName -notmatch '^report(?:-cinque-durate)?-pc-(\d{13})\.txt$'){throw 'Unexpected explicit report name'}
  $t=[int64]$Matches[1]
  if($t -lt $slot -or $t -gt [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()){throw 'Explicit report outside this period'}
  $snapPath=Join-Path $reports ('snapshot-pc-'+$t+'.json')
  $snap=Get-Content -LiteralPath $snapPath -Encoding UTF8 -Raw|ConvertFrom-Json
  if($snap.id -ne ('pc-'+$t)){throw 'Snapshot identity mismatch'}
  return (Join-Path $reports $ReportName)
 }
 for($i=0;$i -lt 43;$i++){
  foreach($f in @(Get-ChildItem -LiteralPath $reports -Filter '*.txt' -File|Sort-Object Name -Descending)){
   if($f.Name -notmatch '^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z\.txt$'){continue}
   $j=[IO.Path]::ChangeExtension($f.FullName,'json')
   if(!(Test-Path -LiteralPath $j)){continue}
   $rev=Get-Content -LiteralPath $j -Encoding UTF8 -Raw|ConvertFrom-Json
   # A loading brokerage panel can expose names with zero values. Its TXT is
   # invalid even when the JSON and text of the same slot match each other.
   if(@($rev.positions).Count -gt 0 -and @($rev.positions|Where-Object {
      $null -eq $_.marketValueEUR -or $_.marketValueEUR -le 0
   }).Count -gt 0){continue}
   if([int64]$rev.slotAt -eq $slot -and $rev.asOf -ge $slot -and $rev.asOf -lt $slot+1800000){return $f.FullName}
  }
  Start-Sleep -Seconds 5
 }
 throw 'Final report for this period unavailable'
}
try{
 $lock=[IO.File]::Open($lockFile,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
 if(Test-Path -LiteralPath $state){
  $old=Get-Content -LiteralPath $state -Encoding UTF8 -Raw|ConvertFrom-Json
  if($old.status -in @('send_requested','gmail_accepted','receipt_uncertain','confirmed_in_sent')){return}
 }
 $path=PickReport
 $script:chosen=[IO.Path]::GetFileName($path)
 $script:digest=(Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash.ToLowerInvariant()
 $body=[IO.File]::ReadAllText($path,$utf8)
 if($body -notmatch '^TR Segnali' -or $body.Length -lt 120 -or $body.Length -gt 300000){throw 'Invalid review text'}
 $rome=[TimeZoneInfo]::ConvertTime($slotTime,[TimeZoneInfo]::FindSystemTimeZoneById('W. Europe Standard Time'))
 $script:subject='TR Segnali | Revisione portafoglio '+$rome.ToString('dd/MM/yyyy HH:mm')+' Roma | '+$slotId
 if($RecoveryLink -or $ExpectedReportSHA256){
  if(!$ReportName -or $RecoveryLink -notmatch '^https://drive\.google\.com/file/d/[A-Za-z0-9_-]+/view(?:\?usp=drivesdk)?$' -or $ExpectedReportSHA256 -notmatch '^[a-fA-F0-9]{64}$' -or $digest -ne $ExpectedReportSHA256){throw 'Recovery report identity unconfirmed'}
  if(!$old -or $old.status -ne 'before_send_failed'){throw 'Recovery requires an original unsent receipt'}
  $script:recoveredFrom=if($old.recoveredFromReport){$old.recoveredFromReport}else{$old.report}
  $script:recoveredFromSHA=if($old.recoveredFromSHA256){$old.recoveredFromSHA256}else{$old.sha256}
  $localReport=[TimeZoneInfo]::ConvertTime([DateTimeOffset]::FromUnixTimeMilliseconds($reportTick),[TimeZoneInfo]::FindSystemTimeZoneById('W. Europe Standard Time'))
  $script:subject+=' | Aggiornata alle '+$localReport.ToString('HH:mm')
  $body='TR Segnali - Recupero della revisione delle '+$rome.ToString('HH:mm')+'.'+[Environment]::NewLine+
    'Il primo rapporto della fascia non era stato inviato. Segue il rapporto completo aggiornato alle '+$localReport.ToString('HH:mm')+' (ora di Roma).'+[Environment]::NewLine+
    $RecoveryLink+[Environment]::NewLine+[Environment]::NewLine+$body
  $hasher=[Security.Cryptography.SHA256]::Create()
  try{$script:bodyHash=([BitConverter]::ToString($hasher.ComputeHash($utf8.GetBytes($body)))).Replace('-','').ToLowerInvariant()}finally{$hasher.Dispose()}
 }
 for($i=0;$i -lt 60 -and !$transport;$i++){
  try{$transport=[IO.File]::Open((Join-Path $out 'gmail-transport.lock'),[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)}catch [IO.IOException]{Start-Sleep -Seconds 1}
 }
 if(!$transport){throw 'A different period is still using the Gmail composer'}
 $window=GetWindow
 $draft=Compose $window
 $to=Named $draft 'Destinatari diretti';$sub=Named $draft 'Oggetto';$editor=Named $draft 'Corpo del messaggio'
 if(!$sub -or !$editor){throw 'Subject or editor unavailable'}
 $previousSubject=Val $sub;$previousBody=Val $editor
 if((![string]::IsNullOrWhiteSpace($previousSubject) -and $previousSubject -cne $subject) -or (![string]::IsNullOrWhiteSpace($previousBody) -and (Norm $previousBody) -cne (Norm $body))){throw 'Draft contains other content'}
 $existing=@((OfType $draft $kind::Text)|Where-Object {$_.Current.Name -match '^[^\s@]+@[^\s@]+\.[^\s@]+$'})
 if($existing.Count -eq 0){
  if(!$to){throw 'Recipient control unavailable'}
  $to.SetFocus();$to.GetCurrentPattern($vp).SetValue($cfg.recipient);$sub.SetFocus()
 }
 for($i=0;$i -lt 12;$i++){
  $recipients=@((OfType $draft $kind::Text)|Where-Object {$_.Current.Name -match '^[^\s@]+@[^\s@]+\.[^\s@]+$'})
  if($recipients.Count -gt 0){break}
  Start-Sleep -Milliseconds 250
 }
 if($recipients.Count -ne 1 -or $recipients[0].Current.Name -ne $cfg.recipient){throw 'Single recipient unconfirmed'}
 if((Val $sub) -cne $subject){$sub.GetCurrentPattern($vp).SetValue($subject)}
 $expected=Norm $body
 if((Norm (Val $editor)) -cne $expected){$editor.GetCurrentPattern($vp).SetValue($body)}
 $complete=$false
 for($i=0;$i -lt 18;$i++){
  if((Val $sub) -ceq $subject -and (Norm (Val $editor)) -ceq $expected){$complete=$true;break}
  Start-Sleep -Milliseconds 300
 }
 if(!$complete){throw 'Full draft text verification failed'}
 $buttons=@((OfType $draft $kind::Button)|Where-Object {$_.Current.ClassName -match '(^| )aoO( |$)' -and $_.Current.Name -match '^(Invia|Send)(\b|\s)'})
 if($buttons.Count -ne 1){throw 'Send control ambiguous'}
 SaveState 'send_requested' 'Verified a single recipient, official sender and complete report.'
 $phase='issued'
 $buttons[0].GetCurrentPattern($invoke).Invoke()
 for($i=0;$i -lt 10;$i++){
  foreach($message in @('Messaggio inviato.','Messaggio inviato','Message sent','Message sent.')){
   if(Named $window $message){SaveState 'gmail_accepted' 'Gmail displayed its sent confirmation.';return}
  }
  Start-Sleep -Milliseconds 350
 }
 SaveState 'receipt_uncertain' 'Send requested. Verify the unique subject in Sent before any retry.'
}catch{
 if($lock){if($phase -eq 'issued'){SaveState 'receipt_uncertain' 'Send requested; Gmail receipt unresolved.'}else{SaveState 'before_send_failed' $_.Exception.Message}}
 exit 1
}finally{if($transport){$transport.Dispose()};if($lock){$lock.Dispose()}}
