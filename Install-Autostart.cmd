@echo off
setlocal
cd /d "%~dp0"
node scripts/install-windows-startup.mjs
pause
