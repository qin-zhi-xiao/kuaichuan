@echo off
chcp 65001 >nul
cd /d "%~dp0"
if exist telewin.exe goto run
echo [错误] 找不到 telewin.exe，需要先编译：
echo   rustc -O telewin.rs -o telewin.exe
pause
exit /b 1
:run
taskkill /IM telewin.exe /F >nul 2>&1
start "" "%~dp0telewin.exe" "%~dp0提词稿.txt"
echo 提词器已启动（置顶 + 录屏不可见）
echo 快捷键：
echo   空格       播放/暂停自动滚动
echo   左右方向键  上一段/下一段
echo   上下方向键  调字号
echo   鼠标左键按住拖动  移动窗口
echo   [ / ]      缩小 / 放大窗口
echo   滚轮       手动滚动手稿
echo   Esc        退出
