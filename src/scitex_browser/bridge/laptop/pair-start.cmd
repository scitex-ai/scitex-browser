@echo off
rem Installed under %USERPROFILE%\scitex-browser-bridge with a Japanese file name (see README).
rem ASCII only on purpose: all Japanese text is printed by pair.sh inside WSL.
title SciTeX Browser Bridge - pairing
wsl.exe -e bash -lc "exec bash ~/.scitex/browser/bridge/src/laptop/pair.sh %* 2>&1" 2>nul
echo.
pause
