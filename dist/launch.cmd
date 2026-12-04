@echo off
rem Kuaichuan desktop launcher
rem Launched via a .lnk so it shows the shortcut arrow
setlocal
set DIST=%~dp0
set PORT=8765
set CODE=886613
rem HTTP gateway route: reachable without our admin key, the device authenticates itself
set GW=https://eval-lifecycle-d7gf433u22f6c2405-1520376176.ap-shanghai.app.tcloudbase.com/kuaichuan
set EXE=%DIST%kuaichuan.exe
if exist "%EXE%" goto haveexe
rem dist binary is gitignored, a fresh clone only ships releases\kuaichuan.exe
rem copy it into dist so a fresh clone can start without any extra step
if not exist "%DIST%..\releases\kuaichuan.exe" goto noexe
copy /y "%DIST%..\releases\kuaichuan.exe" "%EXE%" >nul
:haveexe

if not exist "%EXE%" goto noexe
rem No admin key needed: the device registers itself with the pairing code and
rem keeps its own token in .device-token. Never ship .cloudbase-apikey.
rem 2026-12-04：默认局域网（云端那条链路的教育版 env 已停用）；要云端就 launch.cmd gw
set MODE=--lan
if /i "%1"=="gw" set MODE=--gw %GW%

rem Port check is done by a tiny inline script. Test-NetConnection takes 22s here
rem (it also does route resolution), which is what made startup feel broken.
set PROBE=$c=New-Object Net.Sockets.TcpClient; try{$c.Connect('127.0.0.1',%PORT%);exit 0}catch{exit 1}

rem Already running -> just open the console
powershell -NoProfile -Command "%PROBE%" >nul 2>&1
if errorlevel 1 goto spawn
goto open

:spawn
start "" "%EXE%" %MODE% --port %PORT% --code %CODE%

set /a N=0
:wait
set /a N+=1
ping -n 1 127.0.0.1 >nul
powershell -NoProfile -Command "%PROBE%" >nul 2>&1
if not errorlevel 1 goto open
if %N% lss 60 goto wait
echo Startup timeout. Open http://127.0.0.1:%PORT%/?t=%CODE%
ping -n 4 127.0.0.1 >nul
exit /b 1

:open
start "" "http://127.0.0.1:%PORT%/?t=%CODE%"
exit /b 0

:noexe
echo kuaichuan.exe not found in %DIST%
pause
exit /b 1
