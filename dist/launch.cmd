@echo off
rem Kuaichuan desktop launcher
rem Launched via a .lnk so it shows the shortcut arrow
setlocal
set DIST=%~dp0
set PORT=8765
set CODE=886613
set GW=https://eval-lifecycle-d7gf433u22f6c2405.api.tcloudbasegateway.com/v1/functions/kuaichuan-relay
set EXE=%DIST%kuaichuan.exe
if exist "%EXE%" goto haveexe
rem dist binary is gitignored, a fresh clone only ships releases\kuaichuan.exe
rem copy it next to the key file so the key lookup still works
if not exist "%DIST%..\releases\kuaichuan.exe" goto noexe
copy /y "%DIST%..\releases\kuaichuan.exe" "%EXE%" >nul
:haveexe

if not exist "%EXE%" goto noexe
set MODE=--gw %GW%
if not exist "%DIST%.cloudbase-apikey" goto nokey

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

:nokey
echo.
echo   .cloudbase-apikey not found - starting in LAN mode.
echo   Phone must be on the same WiFi and connect to this PC directly.
echo   For cloud mode, put .cloudbase-apikey next to kuaichuan.exe.
echo.
set MODE=--lan
goto spawn
