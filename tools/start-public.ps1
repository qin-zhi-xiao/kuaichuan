# 快传 · 公网穿透启动器
# 起一个只听 0.0.0.0:8765 的 kuaichuan（--lan），再用 cloudflared 快速隧道
# 把本机 8765 暴露成一个 https 公网地址，手机在任何网络下都能连。
# 用法：powershell -ExecutionPolicy Bypass -File start-public.ps1 [-Port 8765] [-Code 886613]
param(
  [int]$Port = 8765,
  [string]$Code = "886613"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)   # …\快传
$dist = Join-Path $root "dist"
$exe  = Join-Path $dist "kuaichuan.exe"
$cf   = Join-Path $root "tools\cloudflared.exe"

if (-not (Test-Path $exe)) { Write-Host "找不到 $exe" -ForegroundColor Red; exit 1 }
if (-not (Test-Path $cf))  { Write-Host "找不到 $cf，先下载 cloudflared-windows-amd64.exe 放到 tools\" -ForegroundColor Red; exit 1 }

Write-Host "停掉旧的 kuaichuan / cloudflared…"
Get-Process kuaichuan -ErrorAction SilentlyContinue | Stop-Process -Force
Get-Process cloudflared -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 800

Write-Host "启动 kuaichuan（--lan，端口 $Port，配对码 $Code）…"
$wmiArgs = @{
  CommandLine      = '"' + $exe + '" --lan --port ' + $Port + ' --code ' + $Code
  CurrentDirectory = $dist
}
Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments $wmiArgs | Out-Null

$ok = $false
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Milliseconds 500
  try {
    $c = New-Object Net.Sockets.TcpClient
    $c.Connect("127.0.0.1", $Port); $c.Close()
    $ok = $true; break
  } catch { }
}
if (-not $ok) { Write-Host "端口 $Port 没起来" -ForegroundColor Red; exit 1 }

$log = Join-Path $env:TEMP "kc-tunnel.err"
Remove-Item $log -ErrorAction SilentlyContinue
Write-Host "启动 cloudflared 隧道…"
Start-Process -FilePath $cf -ArgumentList "tunnel", "--url", "http://127.0.0.1:$Port", "--no-autoupdate" `
  -RedirectStandardOutput (Join-Path $env:TEMP "kc-tunnel.log") -RedirectStandardError $log -WindowStyle Hidden

$url = ""
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Milliseconds 800
  if (Test-Path $log) {
    $m = Select-String -Path $log -Pattern "https://[a-z0-9-]+\.trycloudflare\.com" -AllMatches -ErrorAction SilentlyContinue
    if ($m) { $url = $m[0].Matches[0].Value; break }
  }
}

if (-not $url) { Write-Host "`n没拿到公网地址，看 $log" -ForegroundColor Red; exit 1 }

$url | Set-Content -Path (Join-Path $dist "public-url.txt") -Encoding ASCII

Write-Host ""
Write-Host "  公网地址  $url" -ForegroundColor Green
Write-Host "  配对码    $Code" -ForegroundColor Green
Write-Host "  本机地址  http://127.0.0.1:$Port/?t=$Code" -ForegroundColor DarkGray
Write-Host ""
Write-Host "手机端：配置连接 → 局域网直连 → 手动配置，地址填上面这串（含 https://），令牌填配对码。" -ForegroundColor Yellow
Write-Host "注意：这个地址每次重启隧道都会变；微信小程序还需要把 trycloudflare.com 加进 request 合法域名。" -ForegroundColor Yellow
