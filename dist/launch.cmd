@echo off
setlocal
set "EXE=%~dp0kuaichuan.exe"
if not exist "%EXE%" (
  if not exist "%~dp0..\releases\kuaichuan.exe" goto missing
  copy /b "%~dp0..\releases\kuaichuan.exe" "%EXE%" >nul
  if errorlevel 1 goto missing
)
if /i "%~1"=="lan" (
  start "" "%EXE%" --lan
) else (
  start "" "%EXE%"
)
exit /b %errorlevel%

:missing
echo Cannot prepare kuaichuan.exe. Check the release files and folder permissions.
pause
exit /b 1
