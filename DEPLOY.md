# DEPLOY.md — Despliegue de TrazoGraph (Supabase + Render + Netlify)

Guía paso a paso para publicar el sistema completo. Orden recomendado:
**1) Base de datos → 2) GitHub → 3) Backend (Render) → 4) Frontend (Netlify)**.

> El proyecto ya trae los archivos de despliegue: `netlify.toml`, `render.yaml`,
> `railway.json`, `Procfile`, `.python-version`. El `.env` **no** se sube (está en
> `.gitignore`). Railway se descartó: el trial expiró y no permite desplegar.

## Estado actual del despliegue (importante)

- **Frontend:** publicado en Netlify en `https://trazograph.netlify.app/app`
  (usa `/app`, sin barra final). Es una **demo**: incluye el chip
  «🧪 Modo demo · datos simulados» y los datos del catastro son de ejemplo.
- **Backend:** alojado en **Render** (fuera de la PC del usuario), plan free,
  servicio `trazograph-api` → `https://trazograph-api.onrender.com`. La GUI de
  Netlify apunta a esa URL desde `gui/static/config.js`. `DATABASE_URL` está
  configurada como **secreto** en Render (nunca se sube al repo) y
  `CORS_ORIGINS=https://trazograph.netlify.app`. `/health` devuelve
  `{"status":"ok"}` comprobando la BD con `SELECT 1`.
  - El plan free **duerme** el servicio tras ~15 min sin tráfico: la primera
    petición puede tardar 30-60 s en despertar. No es una caída.
  - No se usa Cloudflared ni ningún túnel en la PC: nada depende de que la PC
    esté encendida. El servidor de Render **no gasta tokens de IA**.
- **Monitorización:** `GET /health` comprueba la BD (`SELECT 1`). Si falla,
  devuelve `503`; antes devolvía `ok` incluso sin base de datos.
- **Límites de la demo:** sin autenticación/RBAC, sin GTFS real, sin migraciones
  automáticas en el arranque, sin re-sembrado oficial y sin tests sobre
  PostgreSQL real. **No usar para decisiones de viaje reales.**

Las secciones siguientes describen **cómo se debería desplegar** la versión
completa; son el paso pendiente para pasar de demo a producción.

---

## 1) Base de datos — Supabase (Postgres + PostGIS)

1. Entra a tu organización → **New project**. Guarda la contraseña de la BD.
2. Habilita PostGIS: **SQL Editor** → ejecuta:
   ```sql
   CREATE EXTENSION IF NOT EXISTS postgis;
   ```
3. Copia la cadena de conexión: **Project Settings → Database → Connection string → URI**.
   Usa el **Session pooler (puerto 5432)** para el backend.
4. Aplica el esquema desde tu máquina (crea tablas, seeds y datos de Maracaibo).
   El runner agrega `?ssl=require` solo si falta:
   ```powershell
   cd "C:\Users\jhonm\Downloads\Proyecto de ADIS\smart-urban-router"
   $env:DATABASE_URL = "postgresql+asyncpg://postgres.TU_REF:TU_PASSWORD@aws-0-XX.pooler.supabase.com:5432/postgres?ssl=require"
   .\.venv\Scripts\python.exe scripts\aplicar_migraciones.py
   ```
   Comprobar: `.\.venv\Scripts\python.exe scripts\aplicar_migraciones.py --listar`

> Si usas el **Transaction pooler (6543)**, el código ya desactiva la caché de
> sentencias de asyncpg automáticamente (detecta el puerto 6543).

---

## 2) Subir el código a GitHub

El repo local ya está inicializado (`main`) con el primer commit.
Crea un repositorio **vacío** en GitHub y luego:

```powershell
cd "C:\Users\jhonm\Downloads\Proyecto de ADIS\smart-urban-router"
git remote add origin https://github.com/TU_USUARIO/trazograph.git
git branch -M main
git push -u origin main
```

> Identidad local usada en el commit: `jhonmariobenavidesgarcia`.
> Cámbiala si quieres con: `git config user.name "..."` / `git config user.email "..."`.

---

## 3) Backend — Render (plan free)

1. Instala la GitHub App de Render en el repo (solo `smart-urban-router`).
2. **New → Web Service** → elige `jhonmariobenavidesgarcia-hash/smart-urban-router`,
   rama `main`. Render detecta Python desde `render.yaml`:
   - Build: `pip install --upgrade pip && pip install -r requirements.txt`
   - Start: `uvicorn api.main:app --host 0.0.0.0 --port $PORT`
   - Health check: `/health`, región `virginia`, plan `free`.
3. En **Environment** del servicio:
   | Variable | Valor |
   |----------|-------|
   | `DATABASE_URL` | cadena de Supabase con `?ssl=require` (**secreto**) |
   | `CORS_ORIGINS` | `https://trazograph.netlify.app` |
   | `LOG_LEVEL` | `INFO` |
4. Render asigna la URL `https://trazograph-api.onrender.com`.
5. Verifica: `https://trazograph-api.onrender.com/health` → `{"status":"ok"}`.

> Nota: `/health` comprueba la BD; si `DATABASE_URL` está mal devuelve `503`.
> Aplica las migraciones **antes** de desplegar. Para apagar el servicio y
> dejar de consumir recursos del host, usa **Suspend** en el panel de Render.

---

## 4) Frontend — Netlify

1. **Add new site → Import from GitHub** y elige `smart-urban-router`.
2. **No toques nada en Build settings**: `netlify.toml` fija `base = "gui"` y
   `publish = "static"` (→ publica `gui/static`) **sin comando de build**. Como
   la base es `gui`, Netlify no ve el `requirements.txt` de la raíz y no
   intenta detectar/instalar Python (`pydantic-core` + Rust) ni nada más.
3. **Deploy**. No hace falta configurar ninguna variable de entorno.
4. Abre `https://TU-SITIO.netlify.app` → **portada** (`index.html`). El botón
   *“Probar TrazoGraph”* abre la aplicación (`app.html`, mapa + asistente 💬).
   Ambos viven en el mismo sitio; la app consulta el backend indicado en
   `config.js` (Render, `https://trazograph-api.onrender.com`).

> Si Netlify ya tiene guardado un **Base directory** o **Build command** en la
> UI, bórralos: los valores previos de la UI pueden chocar con `netlify.toml`.

> La URL del backend se resuelve en **runtime** dentro de
> `gui/static/config.js`: en hosts locales/LAN usa el mismo origen; en Netlify
> apunta a `https://trazograph-api.onrender.com`. Para cambiar de backend,
> edita ese archivo y vuelve a desplegar.

> **Pase Libre (demo):** el módulo de pases de 30 días vive en la portada
> (`gui/static/index.html`) y se genera en el navegador (clave + QR guardados
> en `localStorage`), **sin cobro real**. Para poner tus cuentas de cobro edita
> el objeto `DATOS` dentro de ese archivo (Pago Móvil, Zelle, Binance, PayPal).

---

## 5) Verificación end-to-end

1. `GET https://trazograph-api.onrender.com/health` → `{"status":"ok"}` (si el
   plan free está dormido, la primera llamada tarda ~30-60 s).
2. `GET https://trazograph-api.onrender.com/nodos` → 64 nodos del demo.
3. `GET .../tramos`, `/lineas`, `/estado-red` → datos del catastro simulado.
4. En Netlify `https://trazograph.netlify.app/app`: toca el mapa, calcula una
   ruta, prueba una parada intermedia y pregunta "¿cuánto cuesta el pasaje?".

---

## 6) Registro de fallas (logs)

### Backend (Render)

Cada petición HTTP deja una línea en los logs con `request_id`, método, ruta,
query, estado, duración y cliente:

```
2026-11-08T18:47:02-0400 INFO trazograph.api peticion id=web_mw8fa8lm_ux6l metodo=GET ruta=/nodos-cercanos query=lat=10.641&lon=-71.6065&radio_metros=1200&limite=12 estado=200 duracion_ms=807.7 cliente=127.0.0.1
```

- Ver los logs en vivo: Render → servicio `trazograph-api` → **Logs**
  (o `render logs srv-dbvr9frm8hqs738opj60` con la CLI de Render).
- Los errores 5xx incluyen la traza completa (`error_no_controlado`) y el
  `request_id` también se devuelve en la cabecera `X-Request-ID` y en el JSON
  `{"detail": "...", "request_id": "..."}`.
- Nivel configurable con la variable `LOG_LEVEL` (`INFO` por defecto).

### Frontend (navegador)

`gui/static/logger.js` registra clics, búsquedas, peticiones a la API,
solicitudes de GPS, errores de JavaScript y promesas rechazadas. Los últimos
600 eventos se guardan en `localStorage`.

- En la app: menú **☰ → 📄 Registro de actividad** descarga un JSON con todo.
- En la consola: `trazograph.logs()`, `trazograph.descargar()`,
  `trazograph.copiar()`, `trazograph.limpiar()`.
- El `id` de cada petición del navegador coincide con el `id=` del log de
  Render, así se puede cruzar un fallo del cliente con el servidor.

---

## Problemas comunes

| Síntoma | Causa / solución |
|---------|------------------|
| Render se reinicia en bucle | `DATABASE_URL` incorrecta o sin migraciones aplicadas |
| Error CORS en el navegador | `CORS_ORIGINS` no incluye el dominio de Netlify (sin `/` final) |
| La GUI en Netlify apunta a `localhost` | `gui/static/config.js` no resolvió el host; verifica ese archivo (fuera de local/LAN debe apuntar a Render) |
| `prepared statement` / pooler | Usa puerto 5432 (Session) o 6543 (Transaction); ambos soportados |
| `CREATE EXTENSION postgis` denegado | Habilítala desde el panel de Supabase (Database → Extensions) |
| “Usar mi ubicación” no hace nada desde el teléfono | El navegador solo permite GPS en HTTPS o `localhost`. Abre `https://trazograph.netlify.app`, no `http://IP:8000` |
| “Permiso de ubicación denegado” | Toca el candado de la barra de direcciones → Ubicación → Permitir → recargar |
