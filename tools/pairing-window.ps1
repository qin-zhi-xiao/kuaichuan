param([int]$DesktopPid=0, [int]$Port=8765)
$ErrorActionPreference='Stop'
if (!$DesktopPid) {
    $owners=@(Get-NetTCPConnection -LocalPort $Port -State Listen | Select-Object -ExpandProperty OwningProcess -Unique)
    if ($owners.Count -ne 1) { throw 'Start Kuaichuan first.' }
    $DesktopPid=$owners[0]
}
$desktop=Get-Process -Id $DesktopPid
if ($desktop.ProcessName -ne 'kuaichuan') { throw 'Not a Kuaichuan instance' }
$listener=Get-NetTCPConnection -LocalPort $Port -State Listen -OwningProcess $DesktopPid
if (!$listener) { throw 'Desktop listener not ready' }
$pair=(Get-Content -LiteralPath (Join-Path (Split-Path $desktop.Path) '.device-code') -Raw).Trim()
if ($pair -notmatch '^\d{6}$') { throw 'No six-digit pairing code' }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$panel=[Windows.Forms.Form]::new()
$panel.Text='快传 · 本机配对'
$panel.StartPosition='CenterScreen'
$panel.ClientSize=[Drawing.Size]::new(480,336)
$panel.FormBorderStyle='FixedDialog'
$panel.MaximizeBox=$false
$panel.TopMost=$true
$panel.BackColor=[Drawing.Color]::FromArgb(22,28,36)
# 首次 ShowWindow 可能继承隐藏的控制台启动状态，先用空窗消耗该状态。
$panel.Show()
$panel.Hide()
function Add-Line($text,$top,$height,$size,$color) {
    $label=[Windows.Forms.Label]::new()
    $label.Text=$text
    $label.SetBounds(6,$top,468,$height)
    $label.TextAlign='MiddleCenter'
    $label.Font=[Drawing.Font]::new('Microsoft YaHei UI',$size,[Drawing.FontStyle]::Regular)
    $label.ForeColor=[Drawing.ColorTranslator]::FromHtml($color)
    $panel.Controls.Add($label)
    return $label
}
$heading=Add-Line '云上蓬莱（教育版） → 云端添加' 12 38 14 '#f2f6fc'
$null=Add-Line '配对码' 60 25 11 '#acbbce'
$number=Add-Line '------' 85 62 32 '#ffffff'
$null=Add-Line '动态确认码' 154 26 11 '#acbbce'
$dynamic=Add-Line '------' 181 62 32 '#6ee8bd'
$note=Add-Line '正在读取本机状态…' 250 34 10 '#cad6e8'
$null=Add-Line '请勿分享。关闭此窗口不会退出快传。' 285 34 10 '#acbbce'
$timer=[Windows.Forms.Timer]::new()
$timer.Interval=2000
function Refresh-Codes {
    if ($desktop.HasExited) { $panel.Close(); return }
    try {
        $s=Invoke-RestMethod "http://127.0.0.1:$Port/status" -NoProxy -MaximumRedirection 0 -TimeoutSec 2 -Headers @{'X-KC-Token'=$pair}
        if (!$s.ok -or $s.code -ne $pair -or $s.confirmCode -notmatch '^\d{6}$') { throw 'Unexpected status' }
        if ($s.bound) {
            $number.Text=$dynamic.Text='------'
            $note.Text='已绑定成功，可以关闭本窗口。'
            $panel.Text='快传 · 已绑定'
            $panel.TopMost=$false
            $timer.Stop()
            return
        }
        $number.Text=$pair
        $dynamic.Text=$s.confirmCode
        $panel.Text='快传 · 配对码已就绪'
        $note.Text="确认码剩余 $($s.confirmLeftSec) 秒，过期自动刷新"
    } catch {
        $number.Text=$dynamic.Text='------'
        $note.Text='本机服务暂不可用，正在重试…'
        $panel.Text='快传 · 等待本机服务'
    }
}
$timer.Add_Tick({ Refresh-Codes })
Refresh-Codes
if ($panel.TopMost) { $timer.Start() }
try { [void]$panel.ShowDialog() } finally { $timer.Dispose(); $panel.Dispose() }
