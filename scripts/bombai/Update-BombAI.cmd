@echo off
rem Activate backend changes from the current checkout, then restart the UI/analyzer.
setlocal
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0Launch-BombAI.ps1" -Update %*
if errorlevel 1 (
  echo.
  echo BombAI could not update. Review the message above and the logs in
  echo   %~dp0..\..\.bombai-runtime\
  echo Press any key to close.
  pause >nul
  exit /b 1
)
endlocal
