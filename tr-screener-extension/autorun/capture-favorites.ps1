# Run in the interactive user's session. The browser evidence identifies the
# broker watchlist. UI Automation supplies physical bounds on the same document.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$EvidencePath,
    [Parameter(Mandatory)][string]$OutputPath
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
. (Join-Path $PSScriptRoot 'capture-favorites-window.ps1')
$element = [Windows.Automation.AutomationElement]
$scope = [Windows.Automation.TreeScope]
$type = [Windows.Automation.ControlType]
$trueCondition = [Windows.Automation.Condition]::TrueCondition

function Find-Controls($parent, $controlType) {
    $condition = New-Object Windows.Automation.PropertyCondition($element::ControlTypeProperty, $controlType)
    $parent.FindAll($scope::Descendants, $condition)
}
function Get-UiaValue($node) {
    try { return $node.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value } catch { return '' }
}
function Get-OfficialWindows {
    foreach ($window in $element::RootElement.FindAll($scope::Children, $trueCondition)) {
        if ($window.Current.ClassName -ne 'Chrome_WidgetWin_1' -or $window.Current.Name -notmatch '^Trade Republic(?:$|\s|[|-])') { continue }
        if ((Get-Process -Id $window.Current.ProcessId -ErrorAction SilentlyContinue).ProcessName -notin @('chrome','msedge')) { continue }
        foreach ($doc in (Find-Controls $window $type::Document)) {
            if ($doc.Current.IsOffscreen) { continue }
            try { $uri = [uri](Get-UiaValue $doc) } catch { continue }
            if (!$uri.IsAbsoluteUri -or $uri.Scheme -cne 'https' -or !$uri.IsDefaultPort -or $uri.UserInfo -or $uri.Host -cne 'app.traderepublic.com') { continue }
            [pscustomobject]@{ Window = $window; Doc = $doc; Path = $uri.AbsolutePath; Uri = $uri }
        }
    }
}
function Get-MatchText([string]$value) {
    (($value.Normalize([Text.NormalizationForm]::FormD) -replace '\p{M}', '').ToLowerInvariant() -replace '[^\p{L}\p{Nd}]', '')
}
function Get-Region($entry, $proof) {
    $watchlistRoute = $entry.Path -match ('^/watchlists?/'+[regex]::Escape($proof.listId)+'/?$')
    if (!$watchlistRoute -and ($entry.Path -cne $proof.path -or $entry.Path -notmatch '^/boards/[A-Za-z0-9_-]+/?$')) { return }
    $doc = $entry.Doc
    $docBox = $doc.Current.BoundingRectangle
    $head = New-Object Windows.Automation.PropertyCondition($element::NameProperty, [string]$proof.listName)
    $sections = @($doc.FindAll($scope::Descendants, $head))
    $reader = [Windows.Automation.TreeWalker]::ControlViewWalker
    $matches = @{}
    foreach ($heading in $sections) {
        if ($heading.Current.IsOffscreen) { continue }
        $card = $heading
        for ($i=0; $i -lt 7 -and $null -ne $card; $i++) {
            if ([Windows.Automation.Automation]::Compare($card,$doc)) { break }
            $kind = $card.Current.ControlType
            if ($kind -in @($type::Group,$type::Table,$type::List,$type::DataGrid,$type::Pane) -and !$card.Current.IsOffscreen) {
                $box = $card.Current.BoundingRectangle
                if ($box.Width -ge 180 -and $box.Height -ge 70 -and $docBox.Contains($box)) {
                    $labels = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
                    $mixed = $false
                    foreach ($child in $card.FindAll($scope::Descendants,$trueCondition)) {
                        if ($child.Current.IsOffscreen) { continue }
                        $label = $child.Current.Name
                        if ($label -match '^(Portafoglio|Conto titoli|Liquidit[a\u00e0]|Ordini|Saldo|Investimenti|Accedi|Login|Log in|Portfolio|Cash balance|Screener)$' -or $child.Current.ControlType -eq $type::Edit -or $child.Current.ControlType -eq $type::Window) { $mixed=$true; break }
                        if ($label -and $label.Length -le 180) { [void]$labels.Add((Get-MatchText $label)) }
                    }
                    $matched = @($proof.members | Where-Object { $labels.Contains((Get-MatchText $_)) } | Select-Object -First 5)
                    if (!$mixed -and $matched.Count -ge [Math]::Min(2,@($proof.members).Count)) {
                        $key = $card.GetRuntimeId() -join '.'
                        $matches[$key] = [pscustomobject]@{
                            Handle = $entry.Window.Current.NativeWindowHandle; ProcessId = $entry.Window.Current.ProcessId
                            Key = $key; Path = $entry.Path; References = $matched
                            Left = [int][Math]::Ceiling($box.Left); Top = [int][Math]::Ceiling($box.Top)
                            Right = [int][Math]::Floor($box.Right); Bottom = [int][Math]::Floor($box.Bottom)
                        }
                        break # nearest semantic region enclosing title and instrument rows
                    }
                }
            }
            $card = $reader.GetParent($card)
        }
    }
    if ($matches.Count -eq 1) { return @($matches.Values)[0] }
}

function Read-PanelProof {
    if (!(Test-Path -LiteralPath $EvidencePath -PathType Leaf)) { return }
    try { $p = [IO.File]::ReadAllText($EvidencePath) | ConvertFrom-Json } catch { return }
    $list = $p.favoritesSource
    $age = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [long]$list.checkedAt
    $partial = $p.source -ceq 'Trade Republic visible Favorites panel' -and
        $list.complete -is [bool] -and !$list.complete -and $list.authenticated -is [bool] -and $list.authenticated -and
        $list.identityVerified -is [bool] -and $list.identityVerified -and $null -eq $list.total -and
        $list.identityBasis -ceq 'visible instrument identities in a labelled native Favorites panel' -and
        $list.listId -cmatch '^panel-[a-z0-9]+-[0-9]+$' -and $p.sourcePath -cmatch '^/boards/[A-Za-z0-9_-]+/?$'
    if ($list.statusVerified -isnot [bool] -or !$list.statusVerified -or (!$partial -and ($list.complete -isnot [bool] -or !$list.complete)) -or $age -lt 0 -or $age -gt 300000 -or
        $list.listId -notmatch '^[a-zA-Z0-9_-]{1,128}$' -or $list.listName -notmatch '^\s*(?:preferiti|favou?rites?)\s*$' -or
        $p.sourcePath -notmatch '^/(?:boards|watchlists?)/[A-Za-z0-9_-]+/?$' -or
        $list.items -isnot [array] -or $list.items.Count -eq 0 -or $p.instruments -isnot [array]) { return }
    $ids = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach ($id in $list.items) { if ($id -is [string]) { [void]$ids.Add($id) } }
    $members = @($p.instruments | Where-Object { $ids.Contains([string]$_.isin) -and $_.name -is [string] -and $_.name.Length -ge 3 -and $_.name.Length -le 120 } | ForEach-Object { $_.name } | Sort-Object -Unique)
    if (!$members.Count) { return }
    return [pscustomobject]@{ observedAt=$list.checkedAt; listId=$list.listId; listName=$list.listName; path=$p.sourcePath; members=$members }

}

function Get-OcrText([Drawing.Bitmap]$bitmap) {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Foundation,ContentType=WindowsRuntime]
    $null = [Windows.Graphics.Imaging.SoftwareBitmap,Windows.Foundation,ContentType=WindowsRuntime]
    $null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
    $null = [Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
    $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    } | Select-Object -First 1
    function Wait-Result($operation, $itemType) {
        $task = $asTask.MakeGenericMethod(@($itemType)).Invoke($null,@($operation))
        if (!$task.Wait(5000)) { throw 'ocr_timeout' }
        $task.Result
    }
    $stream = [IO.MemoryStream]::new()
    try {
        $bitmap.Save($stream,[Drawing.Imaging.ImageFormat]::Png)
        $stream.Position = 0
        $random = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($stream)
        $decoder = Wait-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($random)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $software = Wait-Result ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
        if (!$engine) { throw 'ocr_unavailable' }
        $result = Wait-Result ($engine.RecognizeAsync($software)) ([Windows.Media.Ocr.OcrResult])
        return $result.Text
    } finally {
        if ($software -is [IDisposable]) { $software.Dispose() }
        if ($random -is [IDisposable]) { $random.Dispose() }
        $stream.Dispose()
    }
}

function Capture-Favorites {
    $windows = @(Get-OfficialWindows)
    if (!$windows.Count) { return @{status='window_unavailable'} }
    $boards = @($windows | Where-Object { $_.Path -notmatch '^/(login|auth)(/|$)' })
    if (!$boards.Count) { return @{status='blocked_auth'} }
    $proof = Read-PanelProof
    if (!$proof) { return @{status='panel_unverified'} }
    $regions = @($boards | ForEach-Object { Get-Region $_ $proof })
    if ($regions.Count -ne 1) { return @{status='panel_unavailable'} }
    $a = $regions[0]
    $bitmap = $null
    $tmp = $null
    try {
        $bitmap = Get-FavoritesWindowBitmap -WindowHandle ([IntPtr]$a.Handle) -ExpectedProcessId $a.ProcessId -Left $a.Left -Top $a.Top -Right $a.Right -Bottom $a.Bottom
        # GPU windows can return a previously composited frame. Check the actual
        # pixels before saving; matching only the accessibility tree is insufficient.
        $ocr = Get-MatchText (Get-OcrText $bitmap)
        $observed = @($a.References | Where-Object { $ocr.Contains((Get-MatchText $_)) })
        if (!$ocr.Contains((Get-MatchText $proof.listName)) -or $observed.Count -lt [Math]::Min(2,$a.References.Count) -or $ocr -match 'contotitoli|numeroditelefono|cashbalance|portafoglio') {
            return @{status='pixels_unverified'}
        }
        $proof2 = Read-PanelProof
        if (!$proof2 -or $proof2.listId -cne $proof.listId -or $proof2.path -cne $proof.path -or $proof2.listName -cne $proof.listName) { return @{status='panel_changed'} }
        $last = @(Get-OfficialWindows | Where-Object {$_.Window.Current.NativeWindowHandle -eq $a.Handle} | ForEach-Object {Get-Region $_ $proof2})
        if ($last.Count -ne 1) { return @{status='panel_changed'} }
        $b=$last[0]
        if ($a.Key -cne $b.Key -or $a.ProcessId -ne $b.ProcessId -or $a.Left -ne $b.Left -or $a.Right -ne $b.Right -or $a.Top -ne $b.Top -or $a.Bottom -ne $b.Bottom) { return @{status='panel_changed'} }
        $out = [IO.Path]::GetFullPath($OutputPath)
        if (![string]::Equals([IO.Path]::GetExtension($out),'.png',[StringComparison]::OrdinalIgnoreCase)) { throw 'invalid_output' }
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($out)) | Out-Null
        $tmp = $out+'.'+[Guid]::NewGuid().ToString('N')+'.tmp'
        $bitmap.Save($tmp,[Drawing.Imaging.ImageFormat]::Png)
        [IO.File]::Move($tmp,$out)
        return @{status='captured'; observedAt=$proof.observedAt; capturedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); width=$bitmap.Width; height=$bitmap.Height; pixelMatches=$observed.Count; sha256=(Get-FileHash -LiteralPath $out -Algorithm SHA256).Hash.ToLowerInvariant()}
    } finally {
        if ($bitmap) { $bitmap.Dispose() }
        if ($tmp -and [IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }
    }
}
if ($MyInvocation.InvocationName -ne '.') {
    try { $receipt = Capture-Favorites } catch { $receipt = @{status='capture_unavailable'} }
    [Console]::WriteLine(($receipt | ConvertTo-Json -Compress))
}
