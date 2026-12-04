$ErrorActionPreference = "Stop"
$root = "C:\Users\覃庆培\Documents\SCP_欧米茄协议\工作区\快传"
$gw = "https://eval-lifecycle-d7gf433u22f6c2405-1520376176.ap-shanghai.app.tcloudbase.com/kuaichuan"
$sec = (Get-Content "$root\dist\.device-secret" -Raw).Trim()

$auth = Invoke-RestMethod -Uri $gw -Method Post -ContentType "application/json" -Body (@{action = "device_auth"; code = "886613"; secret = $sec } | ConvertTo-Json -Compress) -TimeoutSec 30
Write-Output ("auth -> " + ($auth | ConvertTo-Json -Compress))
$tok = $auth.token

$H = @{ "x-kc-device" = $tok }

$send = Invoke-RestMethod -Uri $gw -Method Post -ContentType "application/json" -Headers $H -Body (@{action = "send"; deviceCode = "886613"; kind = "shell"; payload = "echo gw-roundtrip-ok" } | ConvertTo-Json -Compress) -TimeoutSec 30
Write-Output ("send -> " + ($send | ConvertTo-Json -Compress -Depth 4))
$id = $send.id

Start-Sleep -Seconds 8

$get = Invoke-RestMethod -Uri $gw -Method Post -ContentType "application/json" -Headers $H -Body (@{action = "get"; id = $id } | ConvertTo-Json -Compress) -TimeoutSec 30
Write-Output ("get -> " + ($get | ConvertTo-Json -Compress -Depth 4))

Write-Output ""
Write-Output "=== exe 日志尾部 ==="
Get-Content "$root\pc\target\release\run.log" -Tail 8 -ErrorAction SilentlyContinue
