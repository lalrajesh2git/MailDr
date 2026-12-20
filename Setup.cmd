@echo off
setlocal
cd /d "%~dp0"
where py >nul 2>&1
if errorlevel 1 (
    echo Install Python 3.11 or later and enable the Python launcher.
    pause
    exit /b 1
)
if not exist ".venv\Scripts\python.exe" py -3 -m venv .venv
if errorlevel 1 goto failed
".venv\Scripts\python.exe" -m pip install -r requirements.txt
if errorlevel 1 goto failed
echo Setup complete. Double-click Launch.cmd.
echo Install LibreOffice for PDF output and legacy Word files.
echo Install Poppler and Tesseract OCR to read scanned pages.
pause
exit /b 0
:failed
echo Setup failed. Check Python and package-installation access.
pause
exit /b 1
