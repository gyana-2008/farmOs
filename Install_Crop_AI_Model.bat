@echo off
setlocal
cd /d "%~dp0"
echo.
echo  FARM VOICE - OPTIONAL LOCAL CROP AI MODEL
 echo -----------------------------------------
where py >nul 2>nul
if errorlevel 1 (
  where python >nul 2>nul
  if errorlevel 1 (
    echo Python 3.10 or newer was not found. Install Python and enable PATH.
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
  echo Creating the Farm Voice Python environment...
  %PYTHON% -m venv .venv
  if errorlevel 1 goto failed
)
echo Installing CPU-only PyTorch and the image-classification runtime...
".venv\Scripts\python.exe" -m pip install --disable-pip-version-check --upgrade pip
if errorlevel 1 goto failed
".venv\Scripts\python.exe" -m pip install --disable-pip-version-check torch --index-url https://download.pytorch.org/whl/cpu
if errorlevel 1 goto failed
".venv\Scripts\python.exe" -m pip install --disable-pip-version-check "transformers>=4.45,<5" "safetensors>=0.4.5" "huggingface_hub>=0.34,<1.0"
if errorlevel 1 goto failed
echo Downloading and checking the 38-class MobileNetV2 v1.1 model...
".venv\Scripts\python.exe" install_crop_ai_model.py
if errorlevel 1 goto failed
echo.
echo Model is installed. Close and restart Farm Voice using start_windows.bat.
pause
exit /b 0
:oldpython
echo Python 3.10 or newer is required.
pause
exit /b 1
:failed
echo.
echo Model installation failed. Farm Voice's existing tomato reference fallback remains available.
pause
exit /b 1
