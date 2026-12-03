@echo off
setlocal
cd /d "%~dp0"
echo.
echo  FARM VOICE - LOCAL HARDWARE LAUNCHER
echo  ------------------------------------
where py >nul 2>nul
if errorlevel 1 (
  where python >nul 2>nul
  if errorlevel 1 (
    echo Python 3 was not found. Install Python 3.10 or newer and enable Add Python to PATH.
    pause
    exit /b 1
  )
  set PYTHON=python
) else (
  set PYTHON=py -3
)
%PYTHON% -c "import sys; sys.exit(0 if sys.version_info >= (3,10) else 1)"
if errorlevel 1 goto oldpython
if not exist ".venv\Scripts\python.exe" (
  echo Creating local Python environment...
  %PYTHON% -m venv .venv
  if errorlevel 1 goto failed
)
echo Installing / checking serial dependency...
".venv\Scripts\python.exe" -m pip install --disable-pip-version-check -r local-requirements.txt
if errorlevel 1 goto failed
echo.
echo Starting Farm Voice. Leave this window open while using the ESP32.
".venv\Scripts\python.exe" local_hardware.py
if errorlevel 1 goto failed
exit /b 0
:failed
echo.
echo Farm Voice could not start. Read the error above.
pause
exit /b 1

:oldpython
echo Python 3.10 or newer is required. Install a current Python 3 release and enable the Python launcher.
pause
exit /b 1
