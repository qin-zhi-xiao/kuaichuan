#requires -Version 7.2
<#
.SYNOPSIS
  云上蓬莱美术工具：默认只读取北辰模型列表，不会自动生成图片。
.EXAMPLE
  pwsh -File tools/beichen-image.ps1 -Configure
.EXAMPLE
  pwsh -File tools/beichen-image.ps1 -Generate -Model MODEL_ID -Prompt '角色立绘' -Size 1024x1536
#>
[CmdletBinding(DefaultParameterSetName='Check')]
param(
    [Parameter(ParameterSetName='Check')][switch]$Check,
    [Parameter(ParameterSetName='Configure',Mandatory)][switch]$Configure,
    [Parameter(ParameterSetName='Generate',Mandatory)][switch]$Generate,
    [Parameter(ParameterSetName='Generate',Mandatory)]
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$')][string]$Model,
    [Parameter(ParameterSetName='Generate',Mandatory)][ValidateNotNullOrEmpty()][string]$Prompt,
    [Parameter(ParameterSetName='Generate')]
    [ValidateSet('1024x1024','1024x1536','1536x1024','2016x1344','auto')][string]$Size='1024x1024'
)

Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$keyPath=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'YunShangPengLai/Art/beichen.dpapi'
$outputDir=Join-Path $PSScriptRoot '../output/imagegen'

function Get-ArtCredential {
    $custom=$env:BEICHEN_IMAGE_API_KEY
    if (!$custom) { $custom=[Environment]::GetEnvironmentVariable('BEICHEN_IMAGE_API_KEY','User') }
    if ($custom) { return ConvertTo-SecureString $custom.Trim() -AsPlainText -Force }
    if (Test-Path -LiteralPath $keyPath -PathType Leaf) {
        try { return ConvertTo-SecureString ([IO.File]::ReadAllText($keyPath)) }
        catch { throw '本机密钥无法解密，请用当前 Windows 用户重新运行 -Configure。' }
    }
    if ($Generate) { throw '生成需要专用生图密钥，请先运行 -Configure 或设置 BEICHEN_IMAGE_API_KEY。' }
    $legacy=$env:BEICHEN_API_KEY
    if (!$legacy) { $legacy=[Environment]::GetEnvironmentVariable('BEICHEN_API_KEY','User') }
    if (!$legacy) { throw '未配置北辰生图密钥，请运行 -Configure。' }
    Write-Host '当前使用 BEICHEN_API_KEY 仅查询模型，不会用它提交生图。'
    return ConvertTo-SecureString $legacy.Trim() -AsPlainText -Force
}

function Invoke-ArtApi([securestring]$Credential, [hashtable]$Payload) {
    $opts=@{
        Authentication='Bearer'; Token=$Credential
        MaximumRedirection=0; MaximumRetryCount=0; SkipHttpErrorCheck=$true
        Verbose=$false; Debug=$false
    }
    try {
        if ($Payload) {
            $response=Invoke-WebRequest @opts -Uri 'https://api.beichenapi.com/v1/images/generations' `
                -Method Post -ContentType 'application/json; charset=utf-8' -TimeoutSec 300 `
                -Body ([Text.Encoding]::UTF8.GetBytes(($Payload | ConvertTo-Json -Compress)))
        } else {
            $response=Invoke-WebRequest @opts -Uri 'https://api.beichenapi.com/v1/models' -TimeoutSec 15
        }
    } catch {
        throw '北辰请求未完成。若已提交生成，请先查用量记录，不要直接重试。'
    }
    if ($response.StatusCode -ne 200) {
        $detail=''
        try {
            $reason=($response.Content | ConvertFrom-Json -AsHashtable -Depth 10)['error']['message']
            if ($reason -is [string] -and $reason -match 'size|model|format|resolution|parameter|分辨率|格式|模型|尺寸|参数' -and
                $reason -notmatch 'sk-|https?:|[a-zA-Z0-9_-]{30}|Bearer|token|key') {
                $detail=($reason -replace '[\x00-\x1f]',' ').Substring(0,[math]::Min(180,$reason.Length))
            }
        } catch { $detail='' }
        $hint=switch ([int]$response.StatusCode) {
            401 { '请检查密钥是否有效。' }
            403 { '请检查当前密钥的生图分组权限。' }
            429 { '请检查额度或限流状态。' }
            default { '请检查模型名、分组及接口是否支持此操作。' }
        }
        throw "北辰返回 HTTP $($response.StatusCode)。$hint $detail"
    }
    try { $json=$response.Content | ConvertFrom-Json -AsHashtable -Depth 24 }
    catch { throw '北辰没有返回可解析的 JSON。' }
    if ($json.data -isnot [array]) { throw '响应中缺少 data 数组，请核对北辰接口格式。' }
    return $json
}

function Show-ArtModels([securestring]$Credential) {
    $result=Invoke-ArtApi $Credential
    $ids=@($result.data | ForEach-Object { $_['id'] } |
        Where-Object { $_ -cmatch '^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,99}$' -and $_ -notmatch 'sk-' })
    $images=@($ids | Where-Object { $_ -match 'image|dall-e|banana|flux|seedream|imagen|stable-diffusion' })
    Write-Host "北辰鉴权成功，模型数：$($result.data.Count)。"
    if (!$images.Count) {
        Write-Warning '没有发现明确的生图模型。请在北辰确认生图专用分组和模型 ID。'
    } else { Write-Host ('生图候选模型：'+($images -join '、')) }
}

function Save-ArtImage([hashtable]$Item, [ValidatePattern('^[a-z0-9.-]{1,55}$')][string]$Label='image') {
    if ($Item['b64_json']) {
        try { $bytes=[Convert]::FromBase64String($Item['b64_json']) }
        catch { throw '图片编码无效，未保存。' }
    } elseif ($Item['url'] -is [string] -and $Item['url'] -match '^data:image/(?:png|jpeg|webp);base64,') {
        return Save-ArtImage @{b64_json=$Item['url'].Split(',',2)[1]} $Label
    } elseif ($Item['url']) {
        # Only accept same-site downloads. Never forward the API bearer token.
        $uri=$Item['url'] -as [uri]
        if (!$uri -or !$uri.IsAbsoluteUri -or $uri.Scheme -ne 'https' -or !$uri.IsDefaultPort -or
            $uri.UserInfo -or $uri.Host -notin @('beichenapi.com','api.beichenapi.com')) {
            throw '返回了站外图片地址，未自动下载。请在北辰查看本次结果，不要重复提交。'
        }
        try {
            $download=Invoke-WebRequest -Uri $uri -TimeoutSec 60 -MaximumRedirection 0 -MaximumRetryCount 0 -Verbose:$false -Debug:$false
            $bytes=[byte[]]$download.Content
        } catch { throw '图片下载失败，未重新生成。请查看北辰的本次结果。' }
    } else { throw '未收到 b64_json 或图片 URL，请先查北辰任务记录。' }
    if ($bytes.Length -lt 12) { throw '图片过短，未保存。' }
    $sig=[Convert]::ToHexString($bytes,0,12)
    $ext=switch -Regex ($sig) {
        '^89504E470D0A1A0A' {'png'}
        '^FFD8FF' {'jpg'}
        '^52494646........57454250' {'webp'}
        default {throw '返回内容不是受支持的 PNG、JPEG 或 WebP 图片。'}
    }
    $dir=[IO.Directory]::CreateDirectory($outputDir)
    $name='penglai-{0}-{1}-{2}.{3}' -f $Label,(Get-Date -Format 'yyyyMMdd-HHmmss'),[guid]::NewGuid().ToString('N').Substring(0,8),$ext
    $path=Join-Path $dir.FullName $name
    $stream=[IO.File]::Open($path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write)
    try { $stream.Write($bytes,0,$bytes.Length) } finally { $stream.Dispose() }
    return $path
}

function New-ArtImage([securestring]$Credential, [string]$Model, [string]$Prompt, [string]$Size) {
    if (!$Prompt.Trim() -or $Prompt -match 'sk-[a-zA-Z0-9_-]{20,}' -or $Model -match '^sk-') {
        throw '请检查提示词和模型名，不要把密钥作为参数。'
    }
    $payload=@{ model=$Model; prompt=$Prompt; n=1; size=$Size; response_format='b64_json' }
    $result=Invoke-ArtApi $Credential $payload
    if (!$result.data.Count) { throw '图片列表为空，请先查北辰任务记录。' }
    $label=($Model.ToLowerInvariant() -replace '[^a-z0-9.-]','-')
    Save-ArtImage $result.data[0] $label.Substring(0,[math]::Min(55,$label.Length))
}

if ($MyInvocation.InvocationName -eq '.') { return }
if ($Configure) {
    if (!$IsWindows) { throw '非 Windows 环境请设置 BEICHEN_IMAGE_API_KEY。' }
    $credential=Read-Host '输入北辰生图专用密钥（隐藏）' -AsSecureString
    if (!$credential.Length) { throw '未输入密钥。' }
    try {
        Show-ArtModels $credential
        $null=[IO.Directory]::CreateDirectory((Split-Path $keyPath -Parent))
        [IO.File]::WriteAllText($keyPath, (ConvertFrom-SecureString $credential))
        Write-Host '已加密保存到当前 Windows 用户的本地应用数据目录。'
    } finally { $credential.Dispose() }
    return
}

$credential=Get-ArtCredential
try {
    if (!$Generate) { Show-ArtModels $credential; return }
    New-ArtImage $credential $Model $Prompt $Size
} finally { $credential.Dispose() }
