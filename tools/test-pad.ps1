$ErrorActionPreference='Stop'
$adb=Join-Path $env:LOCALAPPDATA 'Kuaichuan\Android\platform-tools\adb.exe'
$dir=New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('kc-pad-'+[guid]::NewGuid()))
$exe=Join-Path $dir.FullName 'kuaichuan.exe'
Copy-Item -LiteralPath (Join-Path $PSScriptRoot '../dist/candidate-1.6.0-rc.1/desktop/kuaichuan.exe') -Destination $exe
$token=[guid]::NewGuid().ToString('N')
$port=Get-Random -Minimum 31000 -Maximum 41000
$proc=Start-Process -FilePath $exe -WorkingDirectory $dir.FullName -ArgumentList "--lan --port $port --token $token" -WindowStyle Hidden -PassThru
$forwarded=$false
function RequestPad($route,$payload) {
    $opt=''
    if($payload){$opt="-H 'Content-Type: application/json' --data '"+($payload | ConvertTo-Json -Compress)+"'"}
    $resp=& $adb -d shell "curl -fsS --max-time 4 -H 'X-KC-Token: $token' $opt '$base/$route'"
    if($LASTEXITCODE){throw "Request failed: $route"}
    $obj=$resp | ConvertFrom-Json
    if(!$obj.ok){throw "Bad response: $route"}
    return $obj
}
try {
    Start-Sleep -Milliseconds 800
    if($proc.HasExited){throw 'Desktop startup failed'}
    $cloud=& $adb -d shell 'curl -fsS --max-time 12 https://relay-356645-10-1544826374.sh.run.tcloudbase.com/health'
    if(!$LASTEXITCODE){'Tablet relay health: '+($cloud | ConvertFrom-Json).ok}
    $padRoute=& $adb -d shell 'ip route get 1.1.1.1'
    $addr=[regex]::Match(($padRoute -join ' '),'src (\d+\.\d+\.\d+\.\d+)').Groups[1].Value
    $ip=(Find-NetRoute -RemoteIPAddress $addr | Where-Object IPAddress | Select-Object -First 1).IPAddress
    $base="http://${ip}:$port"
    $ping=& $adb -d shell "curl -fsS --max-time 3 '$base/ping'"
    if($LASTEXITCODE -or !($ping | ConvertFrom-Json).ok){
        'LAN unavailable; trying USB'
        & $adb -d reverse --no-rebind tcp:$port tcp:$port
        if($LASTEXITCODE){throw 'USB tunnel unavailable'}
        $forwarded=$true
        $base="http://127.0.0.1:$port"
    }else{'Wi-Fi LAN ping: OK'}
    foreach($id in 'padA','padB'){
        $null=RequestPad 'shell' @{sid=$id;shell='cmd'}
        $null=RequestPad 'input' @{sid=$id;text="set KC_PAD=$id`r"}
    }
    foreach($id in 'padA','padB'){
        $watch=[Diagnostics.Stopwatch]::StartNew()
        $null=RequestPad 'input' @{sid=$id;text="echo %KC_PAD%`r"}
        do {$out=RequestPad "screen?sid=$id" $null} until ($out.screen -match "(?m)^$id\s*$" -or $watch.Elapsed.TotalSeconds -gt 6)
        if($out.screen -notmatch "(?m)^$id\s*$"){throw "session mismatch $id"}
        "$id verified in $($watch.ElapsedMilliseconds) ms (including ADB)"
    }
    $null=RequestPad 'session_close' @{sid='padA'}
    $active=(RequestPad 'sessions' $null).sessions.sid
    if($active -contains 'padA' -or $active -notcontains 'padB'){throw 'Close isolation failed'}
    $null=RequestPad 'session_restart' @{sid='padB'}
    $frame=RequestPad 'screen?sid=padB' $null
    if($frame.screen -match 'KC_PAD=padB'){throw 'Stale session'}
    $null=RequestPad 'session_close' @{sid='padB'}
    'Close isolation and restart: OK'
} finally {
    if($forwarded){& $adb -d reverse --remove tcp:$port}
    if(!$proc.HasExited){Stop-Process -InputObject $proc}
}
