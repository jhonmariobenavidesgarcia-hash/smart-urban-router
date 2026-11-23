# Smart Urban Router — TrazoGraph

Plataforma ligera de optimización de rutas peatonales + transporte público
(estilo "Mini-Citymapper" maracucho), con motor de grafos D'Esopo-Pape en RAM,
backend FastAPI, persistencia geoespacial PostGIS, interfaz web (Leaflet +
OpenStreetMap) y asistente conversacional propio (IA local, sin nube).

> 📄 Ver [`CONTEXTO.md`](./CONTEXTO.md) para el resumen ejecutivo de
> arquitectura, diagramas de flujo y contratos de la API.

## ⚠️ Alcance real: DEMO universitaria (simulación)

**TrazoGraph es una simulación académica, no un servicio de transporte en
producción.** El despliegue público (`https://trazograph.netlify.app/app`) se
debe presentar y evaluar como una demo funcional de un MVP.

### Qué es simulado (no lo trates como dato real)

- **Red y catastro:** el grafo, paradas, líneas, POIs y tiempos son datos de
  ejemplo generados para Maracaibo (`scripts/generar_demo_maracaibo.py`), no
  una ingesta GTFS ni información oficial de la Alcaldía o de las empresas.
- **Tiempos y tarifas:** son estimaciones heurísticas calculadas en el cliente;
  no representan frecuencias, congestión real ni precios vigentes.
- **Asistente y capa social:** responden con reglas locales; los reportes,
  apoyos y reputación son datos de prueba sin autenticación de personas.
- **Backend de la demo:** la GUI apunta hoy a un túnel efímero de Cloudflare
  configurado en `gui/static/config.js`. Si la PC o el proceso que lo abre se
  apaga, la app lo avisa y deja de ofrecer rutas: **no hay rutas falsas ni
  respuestas "mock"**. Para un servicio permanente haría falta el despliegue
  real descrito en [`DEPLOY.md`](./DEPLOY.md).

### Reglas explícitas del MVP

- **Máximo 600 m a pie.** La app no propone caminatas largas (p. ej. 6,1 km /
  1 h 21 min) ni autoasigna una parada a 1,9 km. Si no hay parada a 600 m del
  punto real, se pide otro punto; el botón «A pie» se deshabilita con aviso.
- **Caminata calle por calle o nada.** Si el enrutador vial no devuelve
  geometría real, se muestra el aviso en el panel y no se dibuja una recta de
  dos puntos sobre casas y cuadras.
- **Sin datos inventados.** No se muestran `0 m`, ni tarjetas de una ruta
  anterior pegadas al cambiar de origen/destino.
- **`/health` honesto.** Con el servicio arrancado, comprueba PostgreSQL con
  `SELECT 1`; si la BD no responde devuelve `503`. Un `200` significa que la
  API **y** su base están vivas.
- **Reportes con caducidad real.** El peso añadido por un evento (tranca,
  palo de agua, etc.) vuelve a su valor base cuando el reporte expira; votos y
  apoyos usan incrementos atómicos y deduplicación en memoria por votante
  identificado (sin migraciones; en producción requiere tablas con `UNIQUE`).
- **Acceso de demostración.** La GUI pide login antes de cargar la app:
  usuario `demo`, contraseña `trazograph2026` (visibles en el formulario).
  Es un login simulado, no seguridad de producción; se retiró el registro de
  actividad descargable que había en el menú.
- **Menú de usuario o de consulta.** Si no hay cuenta en el equipo se entra
  como **invitado** (solo paradas, rutas y alertas). También se puede **crear
  usuario** desde la portada o desde el login. Con sesión iniciada, la navbar
  muestra avatar/nombre y el menú de la app muestra cuenta, boleto QR, viajes y
  reputación.
- **Cuenta, pase y boleto.** Dentro de la app, **☰ → 🎫 Mi cuenta y boleto**
  guarda nombres, apellidos y plan; el QR se muestra directamente, sin palabra
  de desbloqueo. Planes: Bs 9.500/30 días, Bs 25.650/90 días (–10 %) y
  Bs 91.200/365 días (–20 %).
- **Precios conectados.** `config.js` es la única fuente de tarifas y planes:
  portada, app, cuenta y boleto leen los mismos valores. El Pase Libre se elige
  desde la landing y ese plan llega al boleto QR de la app.
- **Pasaje a precio legal.** US$ 0,50 (Bs 200 a la tasa demo) por persona y
  abordaje, en cada tramo de bus y en el resumen de la ruta. Sin pase se paga
  al contado; con pase se muestra el QR y cuesta Bs 0.

Para los detalles del diagnóstico (qué funciona, qué no y qué queda pendiente
para producción), ver `INFORME_SEGURIDAD.md` y el acta de auditoría de BD.

## Estructura del proyecto

```
smart-urban-router/
│
├── requirements.txt            # Dependencias del backend (Python)
├── pytest.ini                  # Configuración de pytest (asyncio_mode=auto)
├── .env.example                # Variables de entorno de ejemplo (copiar a .env)
├── netlify.toml                # Despliegue del frontend (Netlify)
├── render.yaml                 # Despliegue del backend (Render)
├── railway.json / Procfile     # Legado (Railway descartado)
├── .python-version             # Versión de Python del backend
├── .gitignore                  # Protege .env y .venv de subirse al repo
├── abrir_trazograph.bat            # Lanzador local (levanta API + abre navegador)
├── abrir_trazograph_red.*          # Lanzador para verla desde el teléfono (WiFi)
│
├── infra/docker-compose.yml    # Postgres 16 + PostGIS 3.4 con un comando
│
├── config/settings.py          # CAPA 0 — Configuración (Pydantic Settings)
│
├── core/                       # CAPA 2 — Motor matemático (D'Esopo-Pape)
│   ├── models.py               #   dataclasses: Arista, Grafo, RouteResult
│   ├── solver.py               #   calcular_ruta() + calcular_ruta_multinodo()
│   └── riesgo.py               #   heurística de seguridad peatonal
│
├── database/                   # CAPA 1 — Persistencia (PostgreSQL + PostGIS)
│   ├── connection.py           #   engine/sessions async + carga del grafo (TLS en nube)
│   ├── orm_models.py           #   Nodo, Tramo, ReporteTrafico, HistorialConsulta…
│   ├── geo_queries.py          #   KNN PostGIS: nodo más cercano
│   ├── lugares_catalogo.py     #   lugares conocidos (URU, Sabaneta…) + alias
│   ├── *_repository.py         #   tráfico, catastros, social, consultas
│   └── sql/                     #   DDL + seeds (001…007), SQL plano idempotente
│
├── ai/                         # CAPA 3 — IA local (sin nube)
│   ├── dynamic_weights.py      #   peso_dinamico por congestión + clima
│   └── prediccion.py           #   factor horario/E TA + resumen del estado de red
│
├── api/                        # CAPA 4 — API REST (FastAPI)
│   ├── main.py                 #   app + lifespan + CORS + gui estática
│   ├── schemas.py              #   contratos Pydantic request/response
│   ├── state.py                #   GraphCache (grafo en RAM, asyncio.Lock)
│   ├── enrich.py               #   tramos dibujables + tarifas + resumen humano
│   └── routers/
│       ├── rutas.py            #   POST /calcular-ruta (con waypoints)
│       ├── nodos.py            #   GET  /nodo-cercano · /nodos-cercanos · /lugares
│       ├── trafico.py          #   POST /actualizar-trafico
│       ├── catastro.py         #   /nodos /tramos /lineas /estado-red …
│       ├── ia.py               #   /estimar-tiempo
│       ├── social.py           #   reportes, paradas flexibles, solicitudes, perfil
│       └── asistente.py        #   GET /asistente/faq · POST /asistente
│
├── gui/static/                 # CAPA 5 — Frontend (HTML+CSS+JS, Leaflet)
│   ├── index.html              #   portada (landing; CTA → app.html)
│   ├── app.html · style.css · app.js   #   aplicación: mapa + asistente
│   └── config.js               #   base de la API (mismo origen o la de Render)
│
├── scripts/
│   ├── aplicar_migraciones.py  #   aplica database/sql/*.sql (local o nube)
│   ├── benchmark_solver.py     #   micro-benchmark del solver
│   └── generar_demo_maracaibo.py
│
└── tests/                      # 179 pruebas (unitarias + integración sin BD real)
```

## Convención de responsabilidades (para que nada se mezcle)

| Carpeta      | Responsabilidad única                                          | Nunca debe contener                         |
|--------------|----------------------------------------------------------------|---------------------------------------------|
| `config/`    | Leer variables de entorno / configuración global                | Lógica de negocio, queries SQL              |
| `core/`      | Algoritmos puros en RAM (sin I/O, sin BD, sin red)              | `import asyncpg`, `import fastapi`          |
| `database/`  | Acceso a datos (engine, sesiones, modelos ORM, carga de grafo)  | Lógica del solver, endpoints HTTP           |
| `ai/`        | Cálculo/estimación de `peso_dinamico` y ETA                     | Acceso directo a BD (recibe/devuelve datos) |
| `api/`       | Endpoints HTTP, validación de requests, orquestación de capas   | Lógica del algoritmo, SQL crudo             |
| `gui/`       | Interfaz web: mapa, paneles, asistente de chat                 | Lógica de negocio, acceso directo a BD      |
| `tests/`     | Pruebas unitarias/integración                                   | Código de producción                        |

## Cómo abrir el sistema (uso local)

La GUI **nunca** debe abrirse como archivo `.html` directo: necesita el backend.

**Opción A — doble clic:** ejecuta `abrir_trazograph.bat`. Levanta la API si no
está corriendo y abre el navegador en `http://127.0.0.1:8000/gui/`.

**Opción B — desde el teléfono (misma WiFi):** ejecuta `abrir_trazograph_red.bat`
(usa `abrir_trazograph_red.ps1`). Muestra la IP local y abre
`http://TU-IP:8000/gui/`; puedes abrir ese enlace desde el móvil.

**Opción C — manual:**
```powershell
# 1) Base de datos (una vez): Postgres + PostGIS
cd infra; docker compose up -d; cd ..
# 2) Esquema + datos (una vez)
.\.venv\Scripts\python.exe scripts\aplicar_migraciones.py
# 3) Documentos interactivos de la API
.\.venv\Scripts\python.exe -m uvicorn api.main:app --host 0.0.0.0 --port 8000
# 4) Abrir http://localhost:8000/gui/   (docs en /docs)
```

## Qué hace la interfaz

- **Mapa** (Leaflet + OSM) con paradas individuales (sin globos de clúster que
  parecen paradas duplicadas), tramos con geometría vial verificada y zonas de
  cuidado **ocultas por defecto**: se activan con el perfil 🛡️ Más Segura o con
  el interruptor *Mostrar zonas en el mapa*. Las rectas esquemáticas de 2
  vértices del solver (que cruzaban cuadras y la orilla del lago) **no se
  dibujan en la red de fondo**; solo se traza geometría calle por calle cuando
  se calcula una ruta.
- **Inicio en una sola acción**: al pulsar **Usar mi ubicación** aparece la
  parada más cercana con su distancia, tiempo a pie y líneas. La acción
  principal se adapta: “✅ Estoy en esta parada” si estás cerca o
  “🚏 Salgo desde esta parada” si aún debes caminar.
- **Jerarquía clara**: primero la parada recomendada; las demás paradas
  cercanas quedan en una lista compacta. Al elegir un **lugar** (URU, Sabaneta,
  Paseo Ciencias…) se muestra la parada de bajada y cuánto hay que caminar.
- **Buscador de lugares y paradas**: entiende nombres sin acentos y alias
  (`uru`, `paseo ciencias`, `padilla`), y responde con la parada real más
  cercana al lugar, sin inventar coordenadas.
- **Navegación sobre el mapa**: al iniciar el viaje, el mapa se convierte en la
  guía: ruta resaltada al 100 %, tramo actual en azul, cursor 🟢 con la
  posición GPS en vivo, aviso de **“Bájate en esta parada”**, desvío detectado,
  pausa y cambio de modo. El banner arranca directamente en la acción real —**“Estoy
  caminando hacia la parada La Limpia (Ruta LA LIMPIA)”**— con la calle y los
  metros restantes actualizándose en vivo. El panel se oculta para no tapar el
  mapa y el grafo general baja al 10 % de opacidad. Ya no hay modal de brújula.
- **Orientación visual al caminar**: el punto azul lleva un cono estilo Google
   Maps que gira con la brújula del dispositivo, el `heading` del GPS, el
   desplazamiento entre lecturas o el rumbo hacia el siguiente punto de la
   polilínea peatonal. No hay una flecha secundaria que parpadee sobre el pin.
- **Trazado y cartografía limpia de Maracaibo**: las rutas se recortan a las
   calles reales sin colas ni ramales (vértices duplicados, empalmes largos y
   respaldos en sentido inverso se corrigen antes de dibujar). El buscador prioriza
   el diccionario local —Sabaneta, La Limpia, El Guayabal, Calle 100a,
   Av. Sabaneta— y esas vías/zonas no saturan el mapa con íconos: solo se pintan
   referentes de universidades, salud, terminales y compras. Los "P" de
   estacionamiento del raster de OSM se atenúan al calcular o navegar.
- **Origen exacto sin depender del GPS**: arrastra el pin 🟢 o toca
  **“📌 Fijar origen en el mapa”** para colocarlo en Villa Metro, Calle 100a,
  Av. 19B/20 o cualquier punto. La subida y la caminata inicial se recalculan
  por calles reales de inmediato. En PC se muestra el `accuracy` del GPS y un
  aviso cuando la ubicación es aproximada (±150 m o más).
- **Pasos accesibles y estado del backend**: la tarjeta inferior es clicable y
  abre el panel en el **paso actual** (caminar a la parada → ir en bus →
  bajarse); la lista completa queda plegada en *Ver los N pasos del viaje*.
  La hora de llegada va integrada en el resumen, sin botones de ETA. Cada
  llamada a la API queda registrada (URL, HTTP, duración e `X-Request-ID`) y un
  chip avisa si el backend no responde; en ese caso **no se dibujan rutas de
  respaldo**.
- **Perfiles de ruta**: ⚡ Más Rápida y 🛡️ Más Segura, con advertencias.
- **Asistente 💬**: chat que responde preguntas frecuentes (tarifas, seguridad,
  tráfico, reportes, paradas) y calcula la ruta actual del mapa.
- **Comunidad**: reportar eventos, paradas “a la voz”, feed cercano y
  solicitudes de parada/línea con apoyo.

## Cómo correr las pruebas automatizadas

```powershell
.\.venv\Scripts\python.exe -m pytest tests/ -q
```
157 tests corren **sin Postgres real**: se inyecta un grafo en
`api.state.graph_cache` y se mockean las capas `database` cuando hace falta.
Ningún test ejercita PostgreSQL/PostGIS de verdad; ver el hallazgo D-23 del
acta de auditoría antes de prometer soporte a producción.

## Seguridad

Antes de exponer la app con datos reales, revisa `INFORME_SEGURIDAD.md`:
documenta los hallazgos de la auditoría (escrituras sin autenticación, Pase
Libre solo en cliente, credenciales, CORS, *rate limiting*, privacidad) y el
plan de remediación priorizado. El despliegue actual debe tratarse como demo.

## Despliegue en la nube (Supabase + Render + Netlify/Vercel)

1. **Base de datos — Supabase (Postgres + PostGIS)**
   - Crea el proyecto y habilita PostGIS: SQL Editor →
     `CREATE EXTENSION IF NOT EXISTS postgis;`
   - Copia la *Connection string* (Project Settings → Database). Usa el
     **Session pooler** (puerto 5432) y añade `?ssl=require`.
   - Aplica el esquema desde tu máquina (el runner fuerza TLS y desactiva el
     statement cache si el puerto es el 6543 del transaction pooler):
     ```powershell
     $env:DATABASE_URL = "postgresql+asyncpg://postgres.REF:PASS@aws-0-xx.pooler.supabase.com:5432/postgres?ssl=require"
     .\.venv\Scripts\python.exe scripts\aplicar_migraciones.py
     ```
2. **Backend — Render**
   - Instala la GitHub App de Render en el repo y crea un *Web Service* desde
     `main`; `render.yaml` fija build, start y health check `/health`.
   - Variables de entorno del servicio:
     - `DATABASE_URL` = la cadena de Supabase (con `?ssl=require`).
     - `CORS_ORIGINS` = `https://trazograph.netlify.app,https://trazograph.vercel.app` (sin `/` final; previews de Vercel no incluidas)
     - `LOG_LEVEL` = `INFO`
   - La URL pública es `https://trazograph-api.onrender.com` (plan free: duerme
     tras ~15 min sin tráfico y el primer arranque tarda 30-60 s).
   - Keep-alive: ping suave desde la app abierta y workflow
     `.github/workflows/keepalive-render.yml` cada 10 min (opcional, activar en GitHub Actions).
3. **Frontend — Netlify o Vercel**
   - **Netlify**: `netlify.toml` usa `base = "gui"` y `publish = "static"` sin build.
   - **Vercel**: `vercel.json` publica `gui/static` sin build; mantiene compatibilidad durante la transición.
   - **No requiere variables de entorno**: `gui/static/config.js` resuelve el
     backend en runtime (Render cuando no se sirve desde local/LAN). Para
     apuntar a otro backend, edita ese archivo.

### ⚠️ Nota sobre `CREATE EXTENSION postgis`
Crear la extensión requiere superusuario. Con `infra/docker-compose.yml` el
usuario ya es superusuario. En Supabase, habilita `postgis` una vez desde el
panel (Database → Extensions) o con el SQL de arriba; luego corre las
migraciones normalmente.
