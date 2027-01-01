# Build the Web IDE import archive locally. No browser, login or publish step.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$source = Join-Path $root 'src'
$outDir = Join-Path $root 'dist/edu'
$target = Join-Path $outDir 'kuaichuan-edu.zip'

& node (Join-Path $PSScriptRoot 'check-manifest.js')
if ($LASTEXITCODE -ne 0) { throw 'Education package validation failed' }

Add-Type -AssemblyName System.IO.Compression.FileSystem
$manifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$hashes = @{}
foreach ($item in $manifest.files) {
    if ($item.type -ne 'file') { continue }
    $name = $item.name
    if ($name -cnotmatch '^(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+\.(js|json|wxml|wxss)$' -or $hashes.ContainsKey($name)) {
        throw "Invalid package entry: $name"
    }
    $hashes[$name] = (Get-FileHash -LiteralPath (Join-Path $source $name) -Algorithm SHA256).Hash
}

& node --test (Join-Path $PSScriptRoot 'test-miniapp.cjs')
if ($LASTEXITCODE -ne 0) { throw 'Miniapp tests failed' }

if (-not (Test-Path -LiteralPath $outDir)) {
    New-Item -ItemType Directory -Path $outDir | Out-Null
}
# Check the staging archive before replacing the last successful build.
$stage = Join-Path $outDir ([guid]::NewGuid().ToString('N') + '.tmp')
try {
    $zip = [IO.Compression.ZipFile]::Open($stage, [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($name in ($hashes.Keys | Sort-Object)) {
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $zip, (Join-Path $source $name), $name, [IO.Compression.CompressionLevel]::Optimal
            ) | Out-Null
        }
    } finally { $zip.Dispose() }

    $check = [IO.Compression.ZipFile]::OpenRead($stage)
    try {
        $count = $check.Entries.Count
        foreach ($entry in $check.Entries) {
            $stream = $entry.Open()
            try { $digest = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
            finally { $stream.Dispose() }
            if ($hashes[$entry.FullName] -ne $digest) { throw "Content changed: $($entry.FullName)" }
            $hashes.Remove($entry.FullName)
        }
        if ($hashes.Count) { throw 'Archive is incomplete' }
    } finally { $check.Dispose() }

    if ([IO.File]::Exists($target)) {
        # PowerShell otherwise converts $null to an invalid empty backup path.
        [IO.File]::Replace($stage, $target, [System.Management.Automation.Language.NullString]::Value)
    } else {
        [IO.File]::Move($stage, $target)
    }
    Write-Output "Verified $count files. Local import ZIP: $target"
} finally {
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage }
}
