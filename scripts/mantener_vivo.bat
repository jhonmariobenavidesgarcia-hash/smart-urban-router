@echo off
REM Ejecuta una sola petición keep-alive usando el entorno virtual del repo.
REM Útil para Programador de tareas de Windows cada 10 minutos.
cd /d "%~dp0.."
"%~dp0..\.venv\Scripts\python.exe" "%~dp0mantener_vivo.py" --once
