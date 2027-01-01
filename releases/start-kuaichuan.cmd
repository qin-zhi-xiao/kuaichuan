@echo off
setlocal
if not exist "%~dp0kuaichuan.exe" (
  echo Missing kuaichuan.exe. Extract the complete package first.
  pause
  exit /b 1
)
start "" "%~dp0kuaichuan.exe"
exit /b %errorlevel%
