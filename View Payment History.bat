@echo off
setlocal
rem Gets the latest water and sewer payments from the portals, then opens the payment history page.

set "WATER_DIR=%~dp0Water Bill"
set "SEWER_DIR=%~dp0Sewer Bill"
set "REFRESH_FAILED="

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Please install Node.js or ask Claude to repair this launcher.
  pause
  exit /b 1
)

echo Checking Cleveland Water for new payments...
pushd "%WATER_DIR%"
node "artifact_work\update_payment_tracker.mjs"
if errorlevel 1 set "REFRESH_FAILED=1"
popd

echo.
echo Checking NEORSD for new sewer payments...
pushd "%SEWER_DIR%"
node "artifact_work\update_sewer_payment_tracker.mjs"
if errorlevel 1 set "REFRESH_FAILED=1"
popd

echo.
echo Updating the combined spreadsheet...
pushd "%WATER_DIR%\artifact_work"
node "build_combined_payment_workbook.mjs"
if errorlevel 1 set "REFRESH_FAILED=1"
popd
copy /Y "%WATER_DIR%\outputs\combined_payment_tracker\combined-utility-payment-tracker.xlsx" "%~dp0Check_payments\combined-utility-payment-tracker.xlsx" >nul

echo.
echo Building the payment history page...
pushd "%WATER_DIR%"
node "payment-dashboard\build.mjs"
if errorlevel 1 (
  popd
  echo The payment history page could not be built. Review the error above.
  pause
  exit /b 1
)
popd

start "" "%WATER_DIR%\payment-dashboard\dist\index.html"

if defined REFRESH_FAILED (
  echo.
  echo WARNING: One of the portals could not be checked, so some payments may be missing.
  echo The page shows the last saved data. Review the error above.
  pause
  exit /b 1
)
exit /b 0
