@echo off
setlocal

set "WATER_DIR=%~dp0"
if exist "%~dp0..\Water Bill\artifact_work\update_payment_tracker.mjs" set "WATER_DIR=%~dp0..\Water Bill\"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Please install Node.js or ask Claude to repair this updater.
  pause
  exit /b 1
)

pushd "%WATER_DIR%"
echo Checking Cleveland Water for payment updates...
node "artifact_work\update_payment_tracker.mjs"
set "UPDATE_EXIT=%ERRORLEVEL%"
popd

if not "%UPDATE_EXIT%"=="0" (
  echo.
  echo The payment tracker was not updated. Review the error above.
  pause
  exit /b %UPDATE_EXIT%
)

echo.
echo Payment tracker updated successfully.
pause
exit /b 0
