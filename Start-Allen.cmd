@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Please install Node.js 24 from https://nodejs.org/ then run this file again.
  pause
  exit /b 1
)
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)"
if errorlevel 1 (
  echo This local version requires Node.js 24 or newer. Please update Node.js.
  pause
  exit /b 1
)
node --env-file-if-exists=.env.local scripts/local-supervisor.mjs --open
if errorlevel 1 pause
