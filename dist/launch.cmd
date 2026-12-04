@echo off
rem Kuaichuan desktop launcher
setlocal
set DIST=%~dp0
set PORT=8765
set CODE=886613
set GW=https://eval-lifecycle-d7gf433u22f6c2405-1520376176.ap-shanghai.app.tcloudbase.com/kuaichuan
set EXE=%DIST%kuaichuan.exe
rem default: LAN mode. pass "gw" as first arg to use the cloud relay
set MODE=--lan
if /i "%~1"=="gw" set MODE=--gw %GW%
if exist "%EXE%" goto haveexe
if not exist "%DIST%..\releases\kuaichuan.exe" goto noexe
copy /y "%DIST%..\releases\kuaichuan.exe" "%EXE%" >nul
:haveexe
if not exist "%EXE%" goto noexe
set PROBE=$c=New-Object Net.Sockets.TcpClient; try{$c.Connect('127.0.0.1',%PORT%);exit 0}catch{exit 1}
powershell -NoProfile -Command "%PROBE%" >nul 2>&1
if errorlevel 1 goto spawn
goto open
:spawn
start "" "%EXE%" %MODE% --port %PORT% --code %CODE%
set /a N=0
:wait
set /a N+=1
ping -n 2 127.0.0.1 >nul
powershell -NoProfile -Command "%PROBE%" >nul 2>&1
if not errorlevel 1 goto open
if %N% lss 40 goto wait
echo Startup timeout. Open http://127.0.0.1:%PORT%/?t=%CODE%
pause
exit /b 1
:open
start "" "http://127.0.0.1:%PORT%/?t=%CODE%"
exit /b 0
:noexe
echo kuaichuan.exe not found
pause
exit /b 1
