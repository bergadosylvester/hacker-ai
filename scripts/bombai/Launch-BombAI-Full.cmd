@echo off
rem One-click Mode B: double-click to start the full BombAI Docker engine and open
rem the website. Keeps this window open only if the launch fails, so the error is
rem readable. Pass extra flags through, e.g. Launch-BombAI-Full.cmd -NoBrowser
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Launch-BombAI-Full.ps1" %*
if errorlevel 1 (
  echo.
  echo BombAI could not launch. Review the message above and the logs in
  echo   %~dp0..\..\.bombai-runtime\
  echo Press any key to close.
  pause >nul
)
endlocal
