# Synthetic OCR and provenance guards. Does not enumerate or capture user windows.
$ErrorActionPreference = 'Stop'
$folder = Join-Path ([IO.Path]::GetTempPath()) ('tr-panel-test-'+[Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($folder) | Out-Null
$proofFile = Join-Path $folder 'evidence.json'
$output = Join-Path $folder 'unwritten.png'
. (Join-Path $PSScriptRoot '..\autorun\capture-favorites.ps1') -EvidencePath $proofFile -OutputPath $output
try {
    if ($null -ne (Read-PanelProof)) { throw 'Missing evidence was accepted' }
    $testProof = @{
        sourcePath='/boards/synthetic'; favoritesSource=@{
            listId='fixture-list';listName='Preferiti';complete=$true;statusVerified=$true
            checkedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); items=@('TEST-INSTRUMENT-A','TEST-INSTRUMENT-B')
        }
        instruments=@(@{isin='TEST-INSTRUMENT-A';name='Green Mountain'},@{isin='TEST-INSTRUMENT-B';name='Ocean Wind'},@{isin='OTHER';name='Not a favorite'})
    }
    function Write-Proof { [IO.File]::WriteAllText($proofFile,($testProof|ConvertTo-Json -Compress -Depth 8)) }
    Write-Proof
    $accepted=Read-PanelProof
    if (@($accepted.members).Count -ne 2 -or $accepted.members -contains 'Not a favorite') { throw 'Membership validation failed' }
    $testProof.favoritesSource.complete=$false
    Write-Proof
    if ($null -ne (Read-PanelProof)) { throw 'Incomplete membership was accepted' }
    $testProof.favoritesSource.complete=$true
    $testProof.favoritesSource.checkedAt -= 310000
    Write-Proof
    if ($null -ne (Read-PanelProof)) { throw 'Expired membership was accepted' }
    $bitmap = [Drawing.Bitmap]::new(1000,300)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    $font = [Drawing.Font]::new('Segoe UI',30,[Drawing.FontStyle]::Bold)
    try {
        $graphics.Clear([Drawing.Color]::White)
        $graphics.DrawString("PREFERITI`nGreen Mountain`nOcean Wind",$font,[Drawing.Brushes]::Black,65,45)
        $result = Get-MatchText (Get-OcrText $bitmap)
        if ($result -notmatch 'preferiti' -or $result -notmatch 'greenmountain' -or $result -notmatch 'oceanwind') { throw "OCR fixture mismatch ($result)" }
    } finally { $font.Dispose();$graphics.Dispose();$bitmap.Dispose() }
    if (Test-Path -LiteralPath $output) { throw 'Unexpected bitmap published' }
    [Console]::WriteLine('PASS membership, partial/stale guards and real Windows OCR on a synthetic bitmap')
} finally { [IO.Directory]::Delete($folder,$true) }
