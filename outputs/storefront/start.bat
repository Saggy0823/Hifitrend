@echo off
cd /d "%~dp0"
echo Keep this window open while you use the store.
start "" cmd /c "timeout /t 3 >nul & start http://localhost:4173/storefront/"
node server.mjs
pause
