@echo off
cd /d "%~dp0"
node "payment-dashboard\build.mjs"
if errorlevel 1 (pause & exit /b 1)
start "" "%~dp0payment-dashboard\dist\index.html"
