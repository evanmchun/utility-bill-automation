@echo off
setlocal

cd /d "%~dp0"

echo Generating water usage report...
echo.
call node .\download-water-usage.mjs --days 30 --hourly-days 3 --html .\water-usage-report.html

echo.
if errorlevel 1 (
  echo The report did not finish. The error should be shown above.
) else if exist ".\water-usage-report.html" (
  echo Opening water-usage-report.html...
  start "" ".\water-usage-report.html"
) else (
  echo The command finished, but water-usage-report.html was not found.
)

echo.
echo This window will stay open. You can close it when you are done.
cmd /k
