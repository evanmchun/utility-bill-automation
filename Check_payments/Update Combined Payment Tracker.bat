@echo off
setlocal

set "WATER_DIR=%~dp0..\Water Bill"
set "SEWER_DIR=%~dp0..\Sewer Bill"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Please install Node.js or ask Claude to repair this updater.
  pause
  exit /b 1
)

echo Updating Cleveland Water payments...
pushd "%WATER_DIR%"
node "artifact_work\update_payment_tracker.mjs"
if errorlevel 1 goto :failed
popd

echo.
echo Updating NEORSD sewer payments...
pushd "%SEWER_DIR%"
node "artifact_work\update_sewer_payment_tracker.mjs"
if errorlevel 1 goto :failed
popd

echo.
echo Rebuilding the combined water and sewer workbook...
node "%WATER_DIR%\payment-dashboard\build.mjs"
if errorlevel 1 goto :failed
pushd "%WATER_DIR%\artifact_work"
node "build_combined_payment_workbook.mjs"
if errorlevel 1 goto :failed
popd

copy /Y "%WATER_DIR%\outputs\combined_payment_tracker\combined-utility-payment-tracker.xlsx" "%~dp0combined-utility-payment-tracker.xlsx" >nul
if errorlevel 1 goto :failed

echo.
echo Combined payment tracker updated successfully.
pause
exit /b 0

:failed
set "UPDATE_EXIT=%ERRORLEVEL%"
popd 2>nul
echo.
echo The combined payment tracker was not updated. Review the error above.
pause
exit /b %UPDATE_EXIT%
