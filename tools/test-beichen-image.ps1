#requires -Version 7.2
# Offline contract tests: mock both the authenticated API and image downloads.
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'beichen-image.ps1')

function Assert-Art($Condition, [string]$Name) {
    if (!$Condition) { throw "FAILED: $Name" }
    Write-Host "PASS: $Name"
}

$outputDir=Join-Path ([IO.Path]::GetTempPath()) ('penglai-art-test-'+[guid]::NewGuid().ToString('N'))
$keyPath=Join-Path $outputDir 'dummy.dpapi'
$testSecret=ConvertTo-SecureString 'mock-test' -AsPlainText -Force
$png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
$calls=[Collections.Generic.List[object]]::new()
$status=200
function Invoke-WebRequest {
    [CmdletBinding()]
    param([string]$Uri,$Method,$Authentication,$Token,$MaximumRedirection,$MaximumRetryCount,
        [switch]$SkipHttpErrorCheck,$ContentType,$TimeoutSec,$Body)
    $calls.Add(@{uri=$Uri; auth=$Authentication; token=$Token; redirects=$MaximumRedirection;
        retries=$MaximumRetryCount; body=$Body; method=$Method})
    if ($Uri.EndsWith('/models')) {
        return @{StatusCode=$status;Content='{"data":[{"id":"test-image-model"}]}'}
    }
    if ($Uri.EndsWith('/generations')) {
        if ($status -eq 0) { throw 'mock-test timeout' }
        return @{StatusCode=$status;Content=(@{data=@(@{b64_json=$png})} | ConvertTo-Json -Depth 4)}
    }
    return @{StatusCode=200;Content=[Convert]::FromBase64String($png)}
}

try {
    Show-ArtModels $testSecret
    Assert-Art ($calls.Count -eq 1 -and $calls[0].uri -eq 'https://api.beichenapi.com/v1/models') 'check only lists models'
    $body=@{model='test-image-model';prompt='云上蓬莱 · 福';n=1;size='1024x1536'}
    $result=Invoke-ArtApi $testSecret $body
    $request=$calls[1]
    $decoded=[Text.Encoding]::UTF8.GetString($request.body) | ConvertFrom-Json
    Assert-Art ($request.method -eq 'Post' -and $request.uri -eq 'https://api.beichenapi.com/v1/images/generations' -and
        $request.token -is [securestring] -and $request.auth -eq 'Bearer' -and $request.redirects -eq 0 -and
        $request.retries -eq 0 -and $decoded.prompt -ceq $body.prompt -and $decoded.n -eq 1 -and
        $decoded.model -eq $body.model -and $decoded.size -eq $body.size) 'single UTF-8 image request'
    $path=Save-ArtImage $result.data[0]
    Assert-Art ($path.EndsWith('.png') -and [Convert]::ToBase64String([IO.File]::ReadAllBytes($path)) -ceq $png) 'base64 image bytes'
    $other=Save-ArtImage @{url='https://api.beichenapi.com/mock.png'}
    Assert-Art ($other -ne $path -and !$calls[2].token -and !$calls[2].auth) 'unique names and no key forwarded to downloads'
    foreach ($invalid in @(@{url='https://untrusted.invalid/file.png'},@{url='http://api.beichenapi.com/file.png'},
        @{b64_json='ZmFrZSBpbWFnZSBkYXRh'},@{b64_json='invalid'},@{})) {
        $failed=$false
        try { Save-ArtImage $invalid } catch { $failed=$true }
        Assert-Art ($failed -and $calls.Count -eq 3) 'reject unsafe URL or invalid image'
    }
    foreach ($status in 401,403,429,500,0) {
        $count=$calls.Count
        $failed=$false
        try { Invoke-ArtApi $testSecret $body } catch { $failed=$_.Exception.Message -notmatch 'mock-test' }
        Assert-Art ($failed -and $calls.Count -eq $count+1) "failure $status is sanitized and not retried"
    }
    if ($IsWindows) {
        [IO.File]::WriteAllText($keyPath,(ConvertFrom-SecureString $testSecret))
        $reloaded=ConvertTo-SecureString ([IO.File]::ReadAllText($keyPath))
        Assert-Art ($reloaded.Length -eq $testSecret.Length -and [IO.File]::ReadAllText($keyPath) -notmatch 'mock-test') 'Windows encrypted storage round trip'
        $reloaded.Dispose()
    }
} finally {
    $testSecret.Dispose()
    foreach ($name in 'path','other','keyPath') {
        $file=Get-Variable -Name $name -ValueOnly -ErrorAction SilentlyContinue
        if ($file -and [IO.Path]::GetDirectoryName($file) -eq $outputDir) { [IO.File]::Delete($file) }
    }
    if ([IO.Directory]::Exists($outputDir)) { [IO.Directory]::Delete($outputDir,$false) }
}
