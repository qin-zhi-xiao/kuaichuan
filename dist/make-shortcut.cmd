@echo off
rem Kuaichuan: create a desktop shortcut that starts launch.cmd.
rem Double-click once. No administrator rights needed.
rem ASCII only on purpose: the Chinese shortcut name is built from code points
rem so cmd's OEM codepage cannot mangle it.
setlocal
set HERE=%~dp0
if not exist "%HERE%launch.cmd" goto nolaunch

echo Creating desktop shortcut ...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$n=[string][char]0x5FEB+[char]0x4F20; $d=[Environment]::GetFolderPath('Desktop'); $p=Join-Path $d ($n+'.lnk'); $s=(New-Object -ComObject WScript.Shell).CreateShortcut($p); $s.TargetPath='%HERE%launch.cmd'; $s.WorkingDirectory='%HERE%'; $s.IconLocation=($env:SystemRoot+'\System32\shell32.dll,21'); $s.Description='Kuaichuan desktop launcher'; $s.Save(); Write-Host ('  -> '+$p)"
if errorlevel 1 goto failed

echo.
echo Done. Find the shortcut on your desktop and double-click it.
echo Keep the console window open while you use the phone.
pause
exit /b 0

:nolaunch
echo [ERROR] launch.cmd not found next to this file:
echo         %HERE%
pause
exit /b 1

:failed
echo [ERROR] failed to create the shortcut.
pause
exit /b 1
