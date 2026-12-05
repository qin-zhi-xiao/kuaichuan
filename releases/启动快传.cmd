@echo off
setlocal
set PORT=8765
rem 网关：线上是云托管容器（不是云函数，云函数那版已经停服）
set GW=https://relay-356645-10-1544826374.sh.run.tcloudbase.com

rem 配对码优先级：同目录 .device-code > 现场输入
set CODE=
if exist "%~dp0.device-code" set /p CODE=<"%~dp0.device-code"
if "%CODE%"=="" set /p CODE=请输入配对码（电脑控制台窗口里显示的那串）:

set EXE=%~dp0kuaichuan.exe
if not exist "%EXE%" set EXE=%~dp0kuaichuan-v1.5.0.exe
if not exist "%EXE%" goto noexe

echo.
echo   快传 · 正在连接云端网关…
echo   配对码 %CODE%
echo.
start "" "%EXE%" --gw %GW% --port %PORT% --code %CODE%

set /a N=0
:wait
ping -n 2 127.0.0.1 >nul
set /a N+=1
powershell -NoProfile -Command "if((Test-NetConnection -ComputerName 127.0.0.1 -Port %PORT% -WarningAction SilentlyContinue).TcpTestSucceeded){exit 0}else{exit 1}" >nul 2>&1
if not errorlevel 1 goto ready
if %N% lss 12 goto wait
goto timeout

:ready
start "" "http://127.0.0.1:%PORT%/?t=%CODE%"
exit /b 0

:timeout
echo 启动超时了。可以手动打开 http://127.0.0.1:%PORT%/?t=%CODE%
pause
exit /b 1

:noexe
echo [缺少文件] 当前目录找不到 kuaichuan.exe，请解压完整的压缩包再运行。
pause
exit /b 1
