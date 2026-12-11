@echo off
cd /d "%~dp0"
title LAN Bridge Server
node server.js --open
pause
