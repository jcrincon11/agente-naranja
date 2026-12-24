@echo off
chcp 65001 >nul
title Naranja
cd /d "%~dp0"
if not exist node_modules call npm install --no-fund --no-audit
node src/server.js --abrir
if errorlevel 1 pause
