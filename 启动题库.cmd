@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist "web\index.html" node tools\build-web.mjs
start "" "%~dp0web\index.html"
