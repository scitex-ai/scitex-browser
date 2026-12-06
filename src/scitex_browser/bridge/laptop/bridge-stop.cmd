@echo off
rem Installed under %USERPROFILE%\scitex-browser-bridge with a Japanese file name (see README).
title SciTeX Browser Bridge - stop
wsl.exe -e bash -lc "exec bash ~/.scitex/browser/bridge/src/laptop/stop.sh 2>&1" 2>nul
echo.
pause
