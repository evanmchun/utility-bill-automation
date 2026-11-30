@echo off
setlocal

set "SEWER_DIR=%~dp0"
if exist "%~dp0..\Sewer Bill\artifact_work\update_sewer_payment_tracker.mjs" set "SEWER_DIR=%~dp0..\Sewer Bill\"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Please install Node.js or ask Claude to repair this updater.
  pause
  exit /b 1
)

pushd "%SEWER_DIR%"
echo Checking NEORSD for sewer payment updates...
node "artifact_work\update_sewer_payment_tracker.mjs"
set "UPDATE_EXIT=%ERRORLEVEL%"
popd

if not "%UPDATE_EXIT%"=="0" (
  echo.
  echo The sewer payment tracker was not updated. Review the error above.
  pause
  exit /b %UPDATE_EXIT%
)

echo.
echo Sewer payment tracker updated successfully.
pause
exit /b 0
