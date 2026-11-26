@echo off
rem Kuaichuan: allow inbound 8765 so the phone can reach this PC on the same WiFi.
rem Needs administrator rights: right-click this file -> "Run as administrator".
setlocal
net session >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Not running as administrator.
  echo Right-click this file and choose "Run as administrator".
  pause
  exit /b 1
)

echo Removing old rules for this port (if any)...
netsh advfirewall firewall delete rule name="kuaichuan-8765" >nul 2>&1
netsh advfirewall firewall delete rule name="kuaichuan-exe" >nul 2>&1

echo Adding inbound rule for TCP 8765...
netsh advfirewall firewall add rule name="kuaichuan-8765" dir=in action=allow protocol=TCP localport=8765 profile=any

echo Adding inbound rule for the running exe...
set EXE=%~dp0kuaichuan.exe
netsh advfirewall firewall add rule name="kuaichuan-exe" dir=in action=allow program="%EXE%" enable=yes profile=any

echo.
echo Done. Rules:
netsh advfirewall firewall show rule name="kuaichuan-8765" | findstr /C:"Rule Name" /C:"Enabled" /C:"Action" /C:"LocalPort"
echo.
echo Now tap "??????" in the mini program again.
pause
