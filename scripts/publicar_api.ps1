# =============================================================================
# scripts/publicar_api.ps1
#
# Levanta la API local y un tunel publico de Cloudflare (sin cuenta), y deja
# el frontend de Netlify apuntando a la URL nueva.
#
# Uso:
#   .\scripts\publicar_api.ps1            # levanta API + tunel y publica
#   .\scripts\publicar_api.ps1 -Detener   # apaga API + tunel
#
# Requisitos: Python del .venv ya instalado y git con acceso al remoto.
# Nota: el tunel vive mientras esta PC este encendida y el proceso siga vivo.
# =============================================================================

param([switch]$Detener)

$ErrorActionPreference = "Stop"
$raiz = Split-Path -Parent $PSScriptRoot
Set-Location $raiz

$dirTemp = Join-Path $env:TEMP "opencode"
New-Item -ItemType Directory -Force -Path $dirTemp | Out-Null
$cloudflared = Join-Path $dirTemp "cloudflared.exe"

function Detener-Tunel {
    Get-Process cloudflared -ErrorAction SilentlyContinue | Stop-Process -Force
}

function Detener-Todo {
    Detener-Tunel
    Get-CimInstance Win32_Process -Filter "Name='python.exe'" |
        Where-Object { $_.CommandLine -like "*uvicorn*api.main:app*8011*" } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

if ($Detener) {
    Detener-Todo
    Write-Output "API y tunel detenidos."
    return
}

if (-not (Test-Path $cloudflared)) {
    Write-Output "Descargando cloudflared..."
    Invoke-WebRequest -Uri "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe" -OutFile $cloudflared -UseBasicParsing
}

# 1) API local
$apiViva = $false
try { $null = Invoke-RestMethod -Uri "http://127.0.0.1:8011/health" -TimeoutSec 3; $apiViva = $true } catch {}
if (-not $apiViva) {
    Write-Output "Levantando la API en 127.0.0.1:8011..."
    $env:PYTHONPATH = $raiz
    Start-Process -FilePath (Join-Path $raiz ".venv\Scripts\python.exe") `
        -ArgumentList "-m", "uvicorn", "api.main:app", "--host", "127.0.0.1", "--port", "8011" `
        -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $dirTemp "uv_out.log") `
        -RedirectStandardError (Join-Path $dirTemp "uv_err.log")
    for ($i = 0; $i -lt 40; $i++) {
        Start-Sleep -Milliseconds 750
        try { $null = Invoke-RestMethod -Uri "http://127.0.0.1:8011/health" -TimeoutSec 2; $apiViva = $true; break } catch {}
    }
}
if (-not $apiViva) { throw "La API no arranco. Revisa $dirTemp\uv_err.log" }
Write-Output "API local: OK"

# 2) Tunel publico (solo se reinicia el tunel; la API ya esta arriba)
Detener-Tunel
Remove-Item (Join-Path $dirTemp "cf_err.log") -ErrorAction SilentlyContinue
Start-Process -FilePath $cloudflared `
    -ArgumentList "tunnel", "--url", "http://127.0.0.1:8011", "--no-autoupdate" `
    -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $dirTemp "cf_out.log") `
    -RedirectStandardError (Join-Path $dirTemp "cf_err.log")

$url = $null
for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Seconds 2
    $m = Select-String -Path (Join-Path $dirTemp "cf_err.log") `
        -Pattern "https://[a-z0-9-]+\.trycloudflare\.com" -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($m) { $url = $m.Matches[0].Value; break }
}
if (-not $url) { throw "No se obtuvo URL del tunel. Revisa $dirTemp\cf_err.log" }
Write-Output "URL publica: $url"

# 3) Esperar a que el DNS resuelva antes de publicar
for ($i = 0; $i -lt 40; $i++) {
    try { $null = Invoke-RestMethod -Uri "$url/health" -TimeoutSec 10; break } catch { Start-Sleep -Seconds 3 }
}

# 4) Actualizar config.js y publicar en Netlify
$config = Join-Path $raiz "gui\static\config.js"
$texto = Get-Content $config -Raw
$nuevo = [regex]::Replace($texto, 'https://[a-z0-9-]+\.trycloudflare\.com', $url)
if ($nuevo -ne $texto) {
    Set-Content -Path $config -Value $nuevo -NoNewline -Encoding UTF8
    git add gui/static/config.js
    git commit -m "chore(frontend): actualizar URL del tunel publico" | Out-Null
    git push origin main | Out-Null
    Write-Output "Frontend actualizado; Netlify lo publica en ~10 s."
} else {
    Write-Output "La URL no cambio; no hay nada que publicar."
}
