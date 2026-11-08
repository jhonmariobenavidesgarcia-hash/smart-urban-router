# =============================================================================
#  abrir_trazograph_red.ps1 — Abre TrazoGraph para verla desde el teléfono u otra PC
#  en la misma red (WiFi). Deja la API escuchando en 0.0.0.0 y muestra el enlace.
#  Se lanza con doble clic en "abrir_trazograph_red.bat".
# =============================================================================

$ErrorActionPreference = 'Stop'
$raiz = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $raiz
$py = Join-Path $raiz '.venv\Scripts\python.exe'

if (-not (Test-Path $py)) {
    Write-Host "[ERROR] No se encontro el entorno virtual: $py" -ForegroundColor Red
    exit 1
}

# --- 1. Elegir la IPv4 local "de verdad" (evita loopback, link-local y Radmin) ---
$ip = (Get-NetIPAddress -AddressFamily IPv4 |
        Where-Object {
            $_.IPAddress -notmatch '^(127|169\.254)\.' -and
            $_.InterfaceAlias -notmatch 'Radmin|Loopback'
        } |
        Sort-Object { if ($_.InterfaceAlias -match 'Ethernet') { 0 } elseif ($_.InterfaceAlias -match 'Wi') { 1 } else { 2 } } |
        Select-Object -First 1 -ExpandProperty IPAddress)
if (-not $ip) { $ip = '127.0.0.1' }

# --- 2. ¿Ya escucha en 0.0.0.0? Si no, (re)iniciar la API para la red ---
$escuchandoEnTodas = $false
$conexion = Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction SilentlyContinue
if ($conexion) {
    $escuchandoEnTodas = ($conexion.LocalAddress -contains '0.0.0.0')
    if (-not $escuchandoEnTodas) {
        Write-Host "Reiniciando la API para que sea accesible en la red..." -ForegroundColor Yellow
        $conexion.OwningProcess | Select-Object -Unique | ForEach-Object {
            Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue
        }
        Start-Sleep -Seconds 2
    }
}

if (-not $escuchandoEnTodas) {
    Write-Host "Levantando la API de TrazoGraph en 0.0.0.0:8000 ..."
    Start-Process -FilePath $py `
        -ArgumentList '-m', 'uvicorn', 'api.main:app', '--host', '0.0.0.0', '--port', '8000' `
        -WorkingDirectory $raiz
    Start-Sleep -Seconds 7
}

# --- 3. Mostrar el enlace y abrir el navegador ---
$url = "http://${ip}:8000/gui/app.html"
Write-Host ""
Write-Host "=========================================================" -ForegroundColor DarkGray
Write-Host " TrazoGraph accesible en tu red local:" -ForegroundColor Green
Write-Host "   $url" -ForegroundColor Cyan
Write-Host " Abre ese mismo enlace en el telefono (misma WiFi)." -ForegroundColor Gray
Write-Host "=========================================================" -ForegroundColor DarkGray
Write-Host ""
Write-Host "Si el telefono no abre, ejecuta UNA vez como Administrador:" -ForegroundColor Yellow
Write-Host '  netsh advfirewall firewall add rule name="TrazoGraph 8000" dir=in action=allow protocol=TCP localport=8000'
Write-Host ""
Write-Host "AVISO GPS: los navegadores solo permiten ubicacion en HTTPS o en localhost." -ForegroundColor Yellow
Write-Host "Por http://$ip`:8000 el boton 'Usar mi ubicacion' quedara bloqueado en el telefono." -ForegroundColor Yellow
Write-Host "Para GPS real en el telefono usa: https://trazograph.netlify.app" -ForegroundColor Cyan
Write-Host ""
Start-Process $url
