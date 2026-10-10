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

1. **Add new site → Import from GitHub** y elige `trazograph`.
2. Build: Netlify usa `netlify.toml` (publica `gui/static`). No requiere comando de build extra.
3. En **Site configuration → Environment variables** agrega:
   | Variable | Valor |
   |----------|-------|
   | `TRAZAGRAPH_API_BASE` | `https://TU-API.up.railway.app` |
4. **Deploy**. El build escribe `config.js` con esa URL.
5. Abre `https://TU-SITIO.netlify.app` → carga el mapa y el asistente 💬.

> Alternativa sin repo: **Deploys → Deploy manually** arrastrando la carpeta
> `gui/static`, pero antes edita `gui/static/config.js` con la URL de Railway.

---

## 5) Verificación end-to-end

1. `GET https://TU-API.up.railway.app/health` → ok.
2. `GET https://TU-API.up.railway.app/nodos` → lista con datos (64+ en el demo).
3. En Netlify: toca el mapa, calcula una ruta, prueba una parada intermedia y
   pregunta en el chat "¿cuánto cuesta el pasaje?".
4. `POST https://TU-API.up.railway.app/asistente` con `{"texto":"hola"}` → `intencion: saludo`.

---

## Problemas comunes

| Síntoma | Causa / solución |
|---------|------------------|
| Railway reinicia en bucle | `DATABASE_URL` incorrecta o sin migraciones aplicadas |
| Error CORS en el navegador | `CORS_ORIGINS` no incluye el dominio de Netlify (sin `/` final) |
| Netlify llama a `localhost` | Falta `TRAZAGRAPH_API_BASE` o no re-desplegaste tras añadirla |
| `prepared statement` / pooler | Usa puerto 5432 (Session) o 6543 (Transaction); ambos soportados |
| `CREATE EXTENSION postgis` denegado | Habilítala desde el panel de Supabase (Database → Extensions) |
