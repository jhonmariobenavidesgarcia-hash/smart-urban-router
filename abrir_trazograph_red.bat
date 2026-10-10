@echo off
REM ============================================================
REM  Abre TrazoGraph para verla desde el TELEFONO u otra PC
REM  en la misma red WiFi. Muestra el enlace http://TU-IP:8000/gui/app.html
REM ============================================================
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0abrir_trazograph_red.ps1"
echo.
pause
