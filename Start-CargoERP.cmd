@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>&1
if errorlevel 1 (
  echo Node.js 24.15 or later is required.
  pause
  exit /b 1
)
echo Launching Cargo ERP at http://127.0.0.1:4174/
echo Sign-in details are in data\local-access.txt after the first start.
node server.mjs --port 4174
if errorlevel 1 pause
