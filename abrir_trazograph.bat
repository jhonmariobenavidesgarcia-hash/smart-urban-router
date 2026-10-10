@echo off
REM ============================================================
REM  TrazoGraph - abre la interfaz web correctamente.
REM  Levanta la API si no esta corriendo y abre el navegador
REM  en http://127.0.0.1:8000/gui/app.html (la portada esta en /gui/).
REM ============================================================
setlocal
cd /d "%~dp0"

set "PY=.venv\Scripts\python.exe"
set "URL=http://127.0.0.1:8000/gui/app.html"

if not exist "%PY%" (
  echo [ERROR] No se encontro el entorno virtual: %PY%
  echo Crea el .venv e instala los requisitos antes de usar este lanzador.
  pause
  exit /b 1
)

REM --- Si la API ya responde, no la levantamos de nuevo. ---
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:8000/health' -TimeoutSec 2 | Out-Null; exit 0 } catch { exit 1 }"
if errorlevel 1 (
  echo Levantando la API de TrazoGraph en una ventana nueva...
  start "TrazoGraph API" cmd /k "%PY% -m uvicorn api.main:app --host 127.0.0.1 --port 8000"
  echo Esperando a que arranque...
  timeout /t 7 /nobreak >nul
)

echo Abriendo TrazoGraph en el navegador: %URL%
start "" "%URL%"
endlocal
