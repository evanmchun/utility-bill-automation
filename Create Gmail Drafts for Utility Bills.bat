@echo off
setlocal
cd /d "%~dp0"

rem Check the portals for recent payments first, so tenants who already paid are not billed again.
echo Checking Cleveland Water for recent payments...
pushd "%~dp0Water Bill"
node "artifact_work\update_payment_tracker.mjs" >nul
if errorlevel 1 echo WARNING: Could not refresh water payments. Drafts will use the last saved payments.
popd
echo Checking NEORSD for recent sewer payments...
pushd "%~dp0Sewer Bill"
node "artifact_work\update_sewer_payment_tracker.mjs" >nul
if errorlevel 1 echo WARNING: Could not refresh sewer payments. Drafts will use the last saved payments.
popd
echo.

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "npm run drafts"
echo.
echo Press any key to close this window.
pause >nul
