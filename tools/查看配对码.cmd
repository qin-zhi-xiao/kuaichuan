@echo off
setlocal
pwsh.exe -NoProfile -STA -File "%~dp0pairing-window.ps1"
if errorlevel 1 pause
