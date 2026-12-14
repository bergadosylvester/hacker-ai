@echo off
rem Start the complete BombAI stack. Extra flags include -Restart and -Update.
rem Keep this window open only on failure so the diagnostic is readable.
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Launch-BombAI-Full.ps1" %*
if errorlevel 1 (
  echo.
  echo BombAI could not launch. Review the message above and the logs in
  echo   %~dp0..\..\.bombai-runtime\
  echo Press any key to close.
  pause >nul
  exit /b 1
)
endlocal
