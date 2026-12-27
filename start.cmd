@echo off
cd /d "%~dp0"
setlocal
set "PY=.venv\Scripts\python.exe"
if not exist "%PY%" if exist "..\..\work\venv\Scripts\python.exe" set "PY=..\..\work\venv\Scripts\python.exe"
if not exist "%PY%" (
    python -m venv .venv || goto fail
    "%PY%" -m pip install -r requirements.txt || goto fail
)
"%PY%" -c "import parselmouth" 2>nul
if errorlevel 1 "%PY%" -m pip install -r requirements.txt || goto fail
if not exist "vocals.onnx" (
    "%PY%" -X utf8 setup_model.py || goto fail
)
"%PY%" -X utf8 launch.py
if errorlevel 1 goto fail
exit /b
:fail
echo Could not start Be Hat. See README.md
pause
exit /b 1
