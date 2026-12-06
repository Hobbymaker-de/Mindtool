@echo off
REM Doppelklick startet Mind-Tool (Windows). Fenster offen lassen, solange du arbeitest.
cd /d "%~dp0"
set VENV=%USERPROFILE%\.mindtool\venv
if not exist "%VENV%\Scripts\python.exe" (
  echo Richte Python-Umgebung ein ^(einmalig^) ...
  python -m venv "%VENV%" || (echo Python nicht gefunden - bitte von python.org installieren & pause & exit /b 1)
)
"%VENV%\Scripts\python" -c "import flask, markdown, pygments" 2>nul || "%VENV%\Scripts\pip" install -q -r requirements.txt
"%VENV%\Scripts\python" mindtool.py %*
pause
