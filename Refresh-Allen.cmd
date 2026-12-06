@echo off
setlocal
cd /d "%~dp0"
node --env-file-if-exists=.env.local scripts/refresh-local.mjs
pause
