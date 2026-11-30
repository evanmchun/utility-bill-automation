@echo off
setlocal

cd /d "%~dp0"

node .\download-water-usage.mjs --days 30 --hourly-days 3 --html .\water-usage-report.html >> .\water-usage-alerts.log 2>&1
exit /b %errorlevel%
