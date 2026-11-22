@echo off
rem Double-click to open the site editor (this computer only).
cd /d "%~dp0.."
python "%~dp0server.py"
pause
