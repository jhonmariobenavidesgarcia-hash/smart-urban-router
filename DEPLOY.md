# DEPLOY.md — Despliegue de TrazoGraph (Supabase + Railway + Netlify)

Guía paso a paso para publicar el sistema completo. Orden recomendado:
**1) Base de datos → 2) GitHub → 3) Backend (Railway) → 4) Frontend (Netlify)**.

> El proyecto ya trae los archivos de despliegue: `netlify.toml`, `railway.json`,
> `Procfile`, `.python-version`. El `.env` **no** se sube (está en `.gitignore`).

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

## 3) Backend — Railway

1. **New Project → Deploy from GitHub repo** y elige `trazograph`.
2. Railway detecta Python (Nixpacks) con `Procfile` + `.python-version`.
   No toques comandos: `railway.json` define el arranque y el healthcheck.
3. En **Variables** del servicio:
   | Variable | Valor |
   |----------|-------|
   | `DATABASE_URL` | cadena de Supabase con `?ssl=require` |
   | `CORS_ORIGINS` | `https://TU-SITIO.netlify.app` |
   | `CORS_ALLOW_CREDENTIALS` | `false` |
   | `NODO_CERCANO_RADIO_METROS` | `500.0` |
4. En **Settings → Networking → Generate Domain**: obtén la URL pública.
   Puedes añadir un dominio `trazograph-api.up.railway.app` o similar.
5. Verifica: `https://TU-API.up.railway.app/health` → `{"status":"ok"}`.

> Nota: el arranque carga el grafo desde Supabase; si `DATABASE_URL` está mal,
> el healthcheck falla y Railway reinicia. Aplica las migraciones **antes**.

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
   Ambos viven en el mismo sitio; la app consulta el backend de Railway.

> Si Netlify ya tiene guardado un **Base directory** o **Build command** en la
> UI, bórralos: los valores previos de la UI pueden chocar con `netlify.toml`.

> La URL del backend se resuelve en **runtime** dentro de
> `gui/static/config.js`: usa Railway cuando la GUI no se sirve desde local o
> LAN. Para apuntar a otro backend, edita ese archivo y vuelve a desplegar.

> **Pase Libre (demo):** el módulo de pases de 30 días vive en la portada
> (`gui/static/index.html`) y se genera en el navegador (clave + QR guardados
> en `localStorage`), **sin cobro real**. Para poner tus cuentas de cobro edita
> el objeto `DATOS` dentro de ese archivo (Pago Móvil, Zelle, Binance, PayPal).

---

## 5) Verificación end-to-end

1. `GET https://TU-API.up.railway.app/health` → ok.
2. `GET https://TU-API.up.railway.app/nodos` → lista con datos (64+ en el demo).
3. En Netlify: toca el mapa, calcula una ruta, prueba una parada intermedia y
   pregunta en el chat "¿cuánto cuesta el pasaje?".
4. `POST https://TU-API.up.railway.app/asistente` con `{"texto":"hola"}` → `intencion: saludo`.

---

## 6) Registro de fallas (logs)

### Backend (Railway)

Cada petición HTTP deja una línea en los logs con `request_id`, método, ruta,
query, estado, duración y cliente:

```
2026-11-08T18:47:02-0400 INFO trazograph.api peticion id=web_mw8fa8lm_ux6l metodo=GET ruta=/nodos-cercanos query=lat=10.641&lon=-71.6065&radio_metros=1200&limite=12 estado=200 duracion_ms=807.7 cliente=127.0.0.1
```

- Ver los logs en vivo: `railway logs` (o Railway → servicio `api` → Logs).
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
  Railway, así se puede cruzar un fallo del cliente con el servidor.

---

## Problemas comunes

| Síntoma | Causa / solución |
|---------|------------------|
| Railway reinicia en bucle | `DATABASE_URL` incorrecta o sin migraciones aplicadas |
| Error CORS en el navegador | `CORS_ORIGINS` no incluye el dominio de Netlify (sin `/` final) |
| La GUI en Netlify apunta a `localhost` | `gui/static/config.js` no resolvió el host; verifica ese archivo (fuera de local/LAN debe apuntar a Railway) |
| `prepared statement` / pooler | Usa puerto 5432 (Session) o 6543 (Transaction); ambos soportados |
| `CREATE EXTENSION postgis` denegado | Habilítala desde el panel de Supabase (Database → Extensions) |
| “Usar mi ubicación” no hace nada desde el teléfono | El navegador solo permite GPS en HTTPS o `localhost`. Abre `https://trazograph.netlify.app`, no `http://IP:8000` |
| “Permiso de ubicación denegado” | Toca el candado de la barra de direcciones → Ubicación → Permitir → recargar |
