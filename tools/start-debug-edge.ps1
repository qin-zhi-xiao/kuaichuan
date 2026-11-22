# 启动带调试端口 + Chrome UA 的 Edge（给 push-cdp.js 用）
# 独立配置目录，不影响主人日常那套 Edge。
#
# 为什么绕这么远：
#   1. PowerShell 5.1 的 ProcessStartInfo 没有 ArgumentList（.NET Core 才有），
#      只能塞字符串。
#   2. Start-Process -ArgumentList 会把这个字符串再按空格拆一遍，
#      --user-agent="Mozilla/5.0 (Windows NT..." 只剩第一段 "Mozilla/5.0"。
#   3. 所以借 cmd /c start，并给内层命令整体加引号，空格才保得住。
#
# 为什么要伪装 Chrome：小程序教育平台点「去学习」时会检测 UA 是不是 Chrome，
# 是 Edge 就拦。只检测 UA 一项。
param(
  [string]$Url = "https://edu.weixin.qq.com/"
)

$exe = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
$ud  = "$env:LOCALAPPDATA\kc-edge-debug"
$ua  = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36"

if (-not (Test-Path $ud)) { New-Item -ItemType Directory -Path $ud -Force | Out-Null }

$inner = '"' + $exe + '" ' +
  '--remote-debugging-port=9222 ' +
  '--remote-debugging-address=127.0.0.1 ' +
  '--user-data-dir="' + $ud + '" ' +
  '--user-agent="' + $ua + '" ' +
  $Url

Start-Process -FilePath "cmd.exe" -ArgumentList ('/c start "" ' + $inner) -WindowStyle Hidden | Out-Null

for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Milliseconds 800
  if ((Get-NetTCPConnection -LocalPort 9222 -State Listen -ErrorAction SilentlyContinue | Measure-Object).Count -gt 0) {
    Write-Host "9222 就绪"
    exit 0
  }
}
Write-Host "9222 没起来"
exit 1
