# DEPLOY.md — Despliegue de TrazoGraph (Supabase + Render + Netlify)

Guía paso a paso para publicar el sistema completo. Orden recomendado:
**1) Base de datos → 2) GitHub → 3) Backend (Render) → 4) Frontend (Netlify)**.

> El proyecto ya trae los archivos de despliegue: `netlify.toml`, `vercel.json`,
> `render.yaml`, `railway.json`, `Procfile`, `.python-version`. El `.env` **no** se sube
> (está en `.gitignore`). Railway se descartó: el trial expiró y no permite desplegar.

## Estado actual del despliegue (importante)

- **Frontend:** publicado en Netlify en `https://trazograph.netlify.app/app`
  (usa `/app`, sin barra final). La transición a Vercel se mantiene compatible:
  `vercel.json` publica `gui/static`. Es una **demo** con datos simulados.
- **Backend:** alojado en **Render** (fuera de la PC del usuario), plan free,
  servicio `trazograph-api` → `https://trazograph-api.onrender.com`. La GUI
  apunta a esa URL desde `gui/static/config.js`. `DATABASE_URL` está
  configurada como **secreto** en Render (nunca se sube al repo) y
  `CORS_ORIGINS` debe incluir los dominios frontend permitidos. Valor recomendado
  en Render: `https://trazograph.netlify.app,https://trazograph.vercel.app`
  (con `https://`, separados por coma, **sin barra final**). `/health`
  devuelve `{"status":"ok"}` comprobando la BD con `SELECT 1`.
  - El plan free **duerme** el servicio tras ~15 min sin tráfico: la primera
    petición puede tardar 30-60 s en despertar. No es una caída.
  - Keep-alive A+B: la app hace ping suave a `/health` mientras está abierta y
    `.github/workflows/keepalive-render.yml` puede hacer ping externo cada 10 min.
  - No se usa Cloudflared ni ningún túnel en la PC.
- **Monitorización:** `GET /health` comprueba la BD (`SELECT 1`). Si falla,
  devuelve `503`; antes devolvía `ok` incluso sin base de datos.
- **Límites de la demo:** login simulado sin RBAC real, sin GTFS real, sin migraciones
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
   | `CORS_ORIGINS` | `https://trazograph.netlify.app,https://trazograph.vercel.app` |
   | `LOG_LEVEL` | `INFO` |
4. Render asigna la URL `https://trazograph-api.onrender.com`.
5. Verifica: `https://trazograph-api.onrender.com/health` → `{"status":"ok"}`.

> Nota: `/health` comprueba la BD; si `DATABASE_URL` está mal devuelve `503`.
> Aplica las migraciones **antes** de desplegar. Para apagar el servicio y
> dejar de consumir recursos del host, usa **Suspend** en el panel de Render.

---

## 4) Frontend — Netlify o Vercel (transición compatible)

### Opción A: Netlify (actual)

1. **Add new site → Import from GitHub** y elige `smart-urban-router`.
2. **No toques nada en Build settings**: `netlify.toml` fija `base = "gui"` y
   `publish = "static"` (→ publica `gui/static`) **sin comando de build**.
3. **Deploy**. No hace falta configurar ninguna variable de entorno.
4. Abre `https://TU-SITIO.netlify.app` y luego `/app.html`.

### Opción B: Vercel (preparada en repo)

1. **Add New → Project** en Vercel e importa el mismo repo.
2. Vercel usará `vercel.json`: `outputDirectory = "gui/static"`, sin build.
3. Si la UI pide valores, deja el build command vacío y no uses variables de entorno.
4. Despliega y anota la URL real. Para este proyecto usa `https://trazograph.vercel.app`.
5. En Render, actualiza `CORS_ORIGINS` para incluir Netlify y Vercel:
   `https://trazograph.netlify.app,https://trazograph.vercel.app`.
   > Las URLs preview de Vercel (`*.vercel.app` por deploy) **no** están incluidas por este valor fijo. Si necesitas probar previews contra Render, agrégalas temporalmente a `CORS_ORIGINS` o usa un patrón/proxy; para producción usa siempre el dominio estable `https://trazograph.vercel.app`.

> La URL del backend se resuelve en **runtime** dentro de
> `gui/static/config.js`: en hosts locales/LAN usa el mismo origen; en hosts
> públicos (Netlify o Vercel) apunta a `https://trazograph-api.onrender.com`.
> Para cambiar de backend, edita ese archivo y vuelve a desplegar.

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

### Acceso a la interfaz (demo)

La GUI abre una pantalla de login antes de cargar la aplicación. Puedes entrar
con **🚀 Entrar con la cuenta de demostración** o escribir tus nombres y
apellidos (el identificador se deriva de ellos; no hay campo "Usuario"). Las
credenciales internas de la demo son `demo` / `trazograph2026`.

`POST /login` valida esas credenciales y devuelve un token simbólico que se
guarda en `sessionStorage` (`trazograph_sesion_v1`). El menú **☰ → 🚪 Cerrar
sesión** borra la sesión y recarga la página. No hay registro de actividad
descargable: ese acceso se retiró para que cualquier visitante no pueda
llevarse un JSON con búsquedas, URLs y errores del cliente.

Para diagnosticar fallos se usa el logging del servidor: cada petición lleva
un `X-Request-ID` que aparece en los logs de Render; la GUI lo envía de vuelta
y permite cruzar el error del navegador con la línea del backend.

### Menú de usuario vs. menú de consulta

La barra superior de la portada y el menú de la app cambian según el estado de
la cuenta en ese teléfono o PC:

- **Sin cuenta guardada:** la navbar ofrece **Crear usuario** y **Probar la
  app**. Dentro de la app se entra con **👀 Probar como invitado** y el menú
  muestra solo consultas (paradas, rutas, alertas, asistente y reportes).
- **Con cuenta guardada pero sesión cerrada:** la navbar ofrece **Ingresar** y
  **Modo consulta**.
- **Con sesión iniciada:** la navbar muestra el avatar con el nombre y un menú
  de usuario; la app muestra la cabecera de identidad y las opciones **Mi
  cuenta y boleto**, **Mi boleto / QR**, **Mis viajes**, **Mi reputación** y
  **Cerrar sesión**.

El formulario de **Crear usuario** pide nombres y apellidos (sin campo "Usuario"
ni botones de relleno); el identificador se deriva de ellos. Los usuarios se
guardan solo en `localStorage` (`trazograph_usuarios_v1`) con la contraseña como
huella.

### Cuenta, planes y tarifas (demo)

`config.js` (`window.TRAZAGRAPH_TARIFAS`) es la única fuente de precios: la
portada (`index.html` + `landing.js`), la app (`app.js`) y la cuenta
(`cuenta.js`) leen de ahí el pasaje (US$ 0,50 = Bs 200), los días y el costo de
cada plan. En la landing, el selector del modal **Plan del pase** se genera con
esos planes: cambia el monto y la vigencia, y el boleto resultante guarda
`plan`, `bs` y `dias` en `trazograph_pase`, de modo que el mismo QR se ve en
**🎫 Boleto** dentro de la app. No hay importes duplicados en la landing.

Dentro de la app, **☰ → 🎫 Mi cuenta y boleto** tiene cuatro pestañas:

- **👤 Datos:** nombres, apellidos, cédula (opcional), teléfono y correo de
  verificación. No hay campo "Usuario" ni botones de relleno.
- **💳 Plan:** mensual **Bs 9.500 / 30 días** (el precio de la landing),
  trimestral **Bs 25.650 / 90 días** (–10 %) y anual **Bs 91.200 / 365 días**
  (–20 %). “Simular pago” no cobra nada: solo emite el boleto, previa
  confirmación en dos pasos.
- **🎫 Boleto:** código `TG-XXXX-XXXX-XXXX`, QR y vigencia visibles de forma
  directa, sin texto de "respaldo" ni palabra de desbloqueo. Reutiliza
  `localStorage.trazograph_pase`, el mismo documento que genera la landing.
- **🧾 Viajes:** comprobante de cada viaje con fecha, ruta, forma de pago e
  importe (Bs 0 con pase; pasaje de contado sin él).

**Tarifa del pasaje:** US$ 0,50 por persona y abordaje, según la ley de
transporte público de Maracaibo; a la tasa de referencia de la demo son
**Bs 200**. La API devuelve `tarifa_bolivares`, `tarifa_usd` y `abordajes` por
ruta (un transbordo cuenta como otro abordaje). Sin plan **no se prohíbe ni se
exonera el abordaje**: se paga al subir. Con pase se muestra el QR y el coste
es Bs 0. Los importes y planes viven en `gui/static/config.js` y se replican
en `api/enrich.py`.

---

## Problemas comunes

| Síntoma | Causa / solución |
|---------|------------------|
| Render se reinicia en bucle | `DATABASE_URL` incorrecta o sin migraciones aplicadas |
| Error CORS en el navegador | `CORS_ORIGINS` no incluye el dominio frontend activo (Netlify/Vercel), sin `/` final |
| La GUI en Netlify/Vercel apunta a `localhost` | `gui/static/config.js` no resolvió el host; fuera de local/LAN debe apuntar a Render |
| `prepared statement` / pooler | Usa puerto 5432 (Session) o 6543 (Transaction); ambos soportados |
| `CREATE EXTENSION postgis` denegado | Habilítala desde el panel de Supabase (Database → Extensions) |
| “Usar mi ubicación” no hace nada desde el teléfono | El navegador solo permite GPS en HTTPS o `localhost`. Abre `https://trazograph.netlify.app`, no `http://IP:8000` |
| “Permiso de ubicación denegado” | Toca el candado de la barra de direcciones → Ubicación → Permitir → recargar |
