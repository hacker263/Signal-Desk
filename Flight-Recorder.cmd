@echo off
setlocal
cd /d "%~dp0" || exit /b 1
where.exe node.exe >nul 2>&1
if errorlevel 1 goto missingNode
node.exe -e "process.exit(Number(process.versions.node.split('.')[0])>=26?0:1)"
if errorlevel 1 goto missingNode
if not exist "node_modules\playwright-core\package.json" (
  echo Run npm.cmd ci once in this folder, then reopen Flight-Recorder.cmd.
  pause
  exit /b 1
)
node.exe src\main.mjs %*
set "result=%errorlevel%"
if not "%result%"=="0" pause
exit /b %result%
:missingNode
echo Flight Recorder needs Node.js 26 or later, x64.
pause
exit /b 1
