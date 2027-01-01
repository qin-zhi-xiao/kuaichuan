param([string]$Label = '1.6.0-rc.11')
$ErrorActionPreference = 'Stop'
if ($Label -notmatch '^[A-Za-z0-9.-]+$') { throw 'Invalid candidate label' }
$projectRoot = Split-Path $PSScriptRoot -Parent
# 打包前过版本/拓展性闸门：单一事实来源是 pc/Cargo.toml
& node (Join-Path $PSScriptRoot 'check-versions.cjs')
if ($LASTEXITCODE -ne 0) { throw 'Version gate failed; fix version drift before packaging' }
$cargoVersion = [regex]::Match((Get-Content -LiteralPath (Join-Path $projectRoot 'pc\Cargo.toml') -Raw), '(?m)^version\s*=\s*"([^"]+)"').Groups[1].Value
if ($Label -ne $cargoVersion) { Write-Warning "Label $Label differs from Cargo.toml $cargoVersion (allowed, but confirm)" }
$outputRoot = Join-Path $projectRoot ('dist\candidate-' + $Label)
if (Test-Path -LiteralPath $outputRoot) {
    throw "Candidate already exists; choose a new label: $outputRoot"
}
$exe = Join-Path $projectRoot 'pc\target\release\kuaichuan.exe'
if (-not (Test-Path -LiteralPath $exe)) { throw 'Build the release executable first' }
$srcRoot = Join-Path $projectRoot 'src'
$miniFiles = @(Get-ChildItem -LiteralPath $srcRoot -File -Recurse | Where-Object { $_.Extension -ne '.bak' })
if ($miniFiles | Where-Object { $_.Extension -notin '.js','.json','.wxml','.wxss','.jpg','.png','.svg' }) {
    throw 'Unexpected file type in miniapp source'
}
& (Join-Path $PSScriptRoot 'package-edu.ps1')
$desktopRoot = Join-Path $outputRoot 'desktop'
New-Item -ItemType Directory -Path $desktopRoot | Out-Null
Copy-Item -LiteralPath (Join-Path $projectRoot 'dist/edu/kuaichuan-edu.zip') -Destination $outputRoot
Copy-Item -LiteralPath $exe -Destination (Join-Path $desktopRoot 'kuaichuan.exe')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'start-candidate.cmd') -Destination (Join-Path $desktopRoot '启动快传.cmd')
Compress-Archive -LiteralPath (Join-Path $desktopRoot 'kuaichuan.exe'),(Join-Path $desktopRoot '启动快传.cmd') -DestinationPath (Join-Path $outputRoot 'desktop-win64.zip')
Add-Type -AssemblyName System.IO.Compression.FileSystem
$miniArchive = [System.IO.Compression.ZipFile]::Open((Join-Path $outputRoot 'miniapp.zip'), [System.IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($file in $miniFiles) {
        $relative = $file.FullName.Substring($srcRoot.Length + 1).Replace('\', '/')
        [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($miniArchive, $file.FullName, $relative, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
    }
} finally {
    $miniArchive.Dispose()
}
$relayRoot = Join-Path $projectRoot 'cloud\kuaichuan-relay'
$relayFiles = @('index.js','bindings.js','bindings.sql','package.json','package-lock.json','Dockerfile')
Compress-Archive -LiteralPath ($relayFiles | ForEach-Object { Join-Path $relayRoot $_ }) -DestinationPath (Join-Path $outputRoot 'relay.zip')
# 云托管版：同样源码 + cloudbaserc.json，避免部署时缺建表脚本/环境配置
$managedRoot = Join-Path $outputRoot 'relay-managed'
New-Item -ItemType Directory -Path $managedRoot | Out-Null
Copy-Item -LiteralPath ($relayFiles | ForEach-Object { Join-Path $relayRoot $_ }) -Destination $managedRoot
Copy-Item -LiteralPath (Join-Path $relayRoot 'cloudbaserc.json') -Destination $managedRoot
Compress-Archive -LiteralPath (Get-ChildItem -LiteralPath $managedRoot -File | ForEach-Object { $_.FullName }) -DestinationPath (Join-Path $outputRoot 'relay-managed.zip')
$fnRoot = Join-Path $projectRoot 'cloud\kuaichuan-fn'
Compress-Archive -LiteralPath (Join-Path $fnRoot 'index.js'),(Join-Path $fnRoot 'package.json') -DestinationPath (Join-Path $outputRoot 'legacy-cloud-function.zip')
$expected = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash
$actual = (Get-FileHash -LiteralPath (Join-Path $desktopRoot 'kuaichuan.exe') -Algorithm SHA256).Hash
if ($actual -ne $expected) { throw 'Executable copy hash mismatch' }
Get-ChildItem -LiteralPath $outputRoot -File | Get-FileHash -Algorithm SHA256 | Format-Table Path,Hash -AutoSize
