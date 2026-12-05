@echo off
rem Kuaichuan desktop launcher
rem Default: cloud relay mode (gw). Pass "lan" as first arg for LAN-only mode.
setlocal
set DIST=%~dp0
set PORT=8765
rem 配对码优先读同目录 .device-code（被 .gitignore 挡住，不进公开仓库）；
rem 没有这个文件时才回落到仓库默认值。
set CODE=
if exist "%DIST%.device-code" set /p CODE=<"%DIST%.device-code"
if "%CODE%"=="" set CODE=886613
set GW=https://relay-356645-10-1544826374.sh.run.tcloudbase.com
set EXE=%DIST%kuaichuan.exe
set MODE=--gw %GW%
if /i "%~1"=="lan" set MODE=--lan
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
