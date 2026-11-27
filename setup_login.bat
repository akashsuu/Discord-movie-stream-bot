@echo off
title Discord Account Login Setup
cd /d "%~dp0"
echo ====================================================================
echo   Discord Stream Bot - Interactive Account Login Setup
echo ====================================================================
echo.
echo Opening Discord in your persistent browser profile...
echo.
echo [1] Please log into your Discord account (QR Code or Email/Password).
echo [2] Once you see your chats, your login session is permanently saved!
echo [3] You can then close the Chrome browser window.
echo.
node "%~dp0login.js" setup
pause
