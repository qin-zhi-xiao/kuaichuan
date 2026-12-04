# 开一条公网隧道，把本机 8765 暴露成 https 地址（不需要任何账号）
#
# 用法：powershell -File tools\tunnel.ps1
# 输出：手机端「添加设备 → 局域网直连」里填这个 https 地址，配对码照旧。
#
# 注意：快速隧道的地址每次重启都会变，且只在 cloudflared 进程活着时有效。
param(
  [int]$Port = 8765,
  [switch]$Stop
)

$root = Split-Path -Parent $PSScriptRoot
$exe  = Join-Path $PSScriptRoot 'bin\cloudflared.exe'
$log  = Join-Path $PSScriptRoot 'bin\tunnel.log'
$urlFile = Join-Path $PSScriptRoot 'bin\tunnel-url.txt'

if ($Stop) {
  Get-Process cloudflared -ErrorAction SilentlyContinue | Stop-Process -Force
  Write-Host '隧道已关闭'
  exit 0
}

if (-not (Test-Path $exe)) {
  Write-Host "缺少 $exe —— 先下载 cloudflared-windows-amd64.exe 放到 tools\bin\"
  exit 1
}

# 电脑端没在跑就先说清楚，免得隧道指向一个空端口
try {
  $p = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/ping" -TimeoutSec 3 -UseBasicParsing
  Write-Host "电脑端在线：$($p.Content)"
} catch {
  Write-Host "警告：127.0.0.1:$Port 没有响应，先启动 kuaichuan.exe 再开隧道"
}

if (Test-Path $log) { Remove-Item $log -Force }
Start-Process -FilePath $exe `
  -ArgumentList 'tunnel','--url',"http://127.0.0.1:$Port",'--no-autoupdate','--logfile',$log `
  -WindowStyle Hidden `
  -RedirectStandardOutput (Join-Path $PSScriptRoot 'bin\tunnel.out') `
  -RedirectStandardError  (Join-Path $PSScriptRoot 'bin\tunnel.err')

$url = $null
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Milliseconds 800
  if (Test-Path $log) {
    $m = Select-String -Path $log -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -ErrorAction SilentlyContinue |
         Select-Object -First 1
    if ($m) { $url = [regex]::Match($m.Line, 'https://[a-z0-9-]+\.trycloudflare\.com').Value; break }
  }
}

if (-not $url) { Write-Host '隧道没起来，看 tools\bin\tunnel.log'; exit 1 }

Set-Content -Path $urlFile -Value $url -NoNewline
Write-Host ''
Write-Host "公网地址： $url"
Write-Host "已写入：   $urlFile"
Write-Host ''
Write-Host '手机端：添加设备 → 局域网直连 → 地址填上面这一整串 → 配对码照旧'
