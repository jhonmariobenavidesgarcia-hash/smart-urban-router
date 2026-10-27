# CONTEXTO.md — Smart Urban Router (TrazoGraph)

Documento de referencia rápida para retomar el proyecto sin releer todo el
código. Complementa (no reemplaza) al `README.md`.

Última revisión: arquitectura de 4 fases + asistente web + despliegue +
iteración móvil "parada cercana + brújula";
**108 tests automatizados pasando** (`pytest tests/ -q`).

---

## 1. Qué es el proyecto, en una frase

Un "mini Citymapper": calculas la ruta más rápida (o más segura) a pie +
bus por puesto entre dos puntos del mapa de Maracaibo, sobre un motor de
grafos propio (D'Esopo-Pape) con datos en PostgreSQL/PostGIS, servido por
FastAPI a una interfaz web con mapa Leaflet y un asistente conversacional
propio (sin nube).

## 2. Capas y responsabilidades

| # | Capa | Carpeta | Estado |
|---|------|---------|--------|
| 0 | Configuración | `config/` | Completa |
| 1 | Persistencia (PostgreSQL + PostGIS) | `database/` | Completa |
| 2 | Motor matemático | `core/` | Completa |
| 3 | IA local (pesos dinámicos + ETA) | `ai/` | Funcional (heurística, no ML) |
| 4 | API REST | `api/` | Completa |
| 5 | Interfaz web + asistente | `gui/` + `api/routers/asistente.py` | Completa |
| 6 | Tests | `tests/` | 108 pruebas |

Regla de oro: `core/` es puro (sin I/O); `api/` orquesta, no implementa el
algoritmo ni escribe SQL crudo; `gui/` solo consume la API por HTTP.

## 3. Flujo de una consulta de ruta (extremo a extremo)

```
Usuario (navegador, gui/static/app.js)
   │ toca el mapa / usa su GPS
   │   → GET /nodos-cercanos (lista de paradas con distancia)
   │        database/geo_queries.py (PostGIS KNN + radio)
   │   → escribe un lugar (URU, Sabaneta…)
   │        GET /lugares → parada real más cercana + metros a pie
   │        database/lugares_catalogo.py (alias, sin geocoding externo)
   │   → el usuario ELIGE la parada correcta en el selector
   │ POST /calcular-ruta { origen_id, destino_id, waypoints[], preferencia_seguridad }
   ▼
api/routers/rutas.py
   │ puntos = [origen, *waypoints, destino]
   │ si len(puntos) > 2 → core.solver.calcular_ruta_multinodo(...)
   │ si no              → core.solver.calcular_ruta(...)
   │ (grafo en RAM vía api/state.py, protegido con asyncio.Lock)
   ▼
api/enrich.py  →  tramos dibujables + tarifa (Bs, un pago por abordaje)
   │              + origen_id/destino_id/distancia/tiempo por tramo
   │              + advertencias/avisos de seguridad
   ▼
Respuesta JSON → app.js dibuja polyline, agrupa tramos en pasos
                 ("Toma la línea X", "Camina N m", "Llegaste")
                 y abre la guía paso a paso.
```

El asistente (`POST /asistente`) reutiliza el mismo solver y el grafo en RAM:
detecta la intención por palabras clave, responde la FAQ correspondiente y,
si recibe `origen_id`/`destino_id`, calcula y resume la ruta en lenguaje humano.

## 4. Endpoints principales

| Método | Ruta | Uso |
|--------|------|-----|
| GET  | `/health` | Vida del servicio |
| GET  | `/nodo-cercano` | Parada más cercana (KNN + radio; compatibilidad/asistente) |
| GET  | `/nodos-cercanos` | Varias paradas cercanas para que el usuario elija (`radio_metros` ≤ 20 km, `limite` 1-25) |
| GET  | `/lugares` | Lugares conocidos (URU, Sabaneta…), alias y paradas reales más cercanas con metros a pie |
| POST | `/calcular-ruta` | Ruta óptima (soporta `waypoints`) |
| POST | `/actualizar-trafico` | Reporta congestión/clima y recarga el grafo |
| GET  | `/nodos` `/tramos` `/lineas` | Catastro para el mapa |
| GET  | `/estado-red` | Conteos + hora pico + factor ETA |
| POST | `/estimar-tiempo` | ETA con IA local |
| POST | `/reportar-evento`, `/confirmar-reporte`, `/feed-cerca` | Comunidad |
| POST | `/nodo-flexible`, `/solicitar-parada`, `/solicitud-parada/{id}/apoyar` | Participación |
| GET  | `/perfil/{usuario_id}` | Reputación del reportero |
| GET  | `/asistente/faq` · POST `/asistente` | Asistente conversacional |

## 5. Cambios por iteración

### 5.1 Base (4 fases)

1. **Persistencia en la nube**: `scripts/aplicar_migraciones.py` (aplica
   `database/sql/*.sql`, bitácora `schema_migrations`, TLS automático en nube);
   `007_renombrar_usuario.sql`; config con CORS.
2. **Refactor de endpoints + motor**: se retiró el bot de Telegram y la
   dependencia `python-telegram-bot`; se renombró `usuario_telegram_id` →
   `usuario_id`; se añadió `calcular_ruta_multinodo` (waypoints) y el router
   `asistente.py`.
3. **Interfaz + asistente**: widget de chat (`gui/static`), selección de
   paradas intermedias en el panel de mapa, `config.js` para apuntar a la API.
4. **DevOps/QA**: `CORSMiddleware` gobernado por `CORS_ORIGINS`, `netlify.toml`
   (frontend), `railway.json` + `Procfile` (backend), y ajuste del pooler de
   Supabase (puerto 6543 → `statement_cache_size=0`). Verificación end-to-end
   contra Postgres real.

### 5.2 Iteración de usabilidad "guía clara" (2026-10)

Objetivo: que una persona entienda **qué parada es la suya**, **qué línea
tomar**, **dónde bajarse** y **cuánto falta**, sin conocimientos previos.

**Backend (aditivo, sin migraciones):**
- Nuevo `GET /nodos-cercanos`: devuelve varias paradas ordenadas por
  distancia (`radio_metros`, `limite` acotados). Reemplaza la elección
  silenciosa de `/nodo-cercano` cuando el usuario toca el mapa.
- `TramoRutaOut` ahora incluye `origen_id`, `destino_id`,
  `distancia_metros` y `tiempo_base_min` (opcionales, compatibles con
  clientes viejos). `api/enrich.py` los rellena.
- 4 tests nuevos: 3 de `/nodos-cercanos` + 1 de los campos de guía.

**GUI (`gui/static/app.html`, `app.js`, `style.css`):**
- Panel "Estoy en" / "Quiero llegar a" con pasos 1-2-3, botón de
  intercambio, GPS y "limpiar".
- Selector único de paradas con filtros (Todas / Paradas de bus / Esquinas),
  búsqueda sin acentos, distancia a pie, minutos y **líneas que pasan** por
  cada parada.
- Al tocar el mapa se abre una **lista de paradas cercanas** (no se elige
  una sola por el usuario); si no hay ninguna en el radio, se explica y se
  ofrece buscar por texto.
- La ubicación GPS se dibuja con círculo de precisión y asigna el origen
  automáticamente, abriendo el destino.
- Resultado de ruta como **lista de pasos** agrupada por modo/línea:
  "Toma la línea X", "Camina N m", "Llegaste", con tarifa y tiempo.
- **Guía paso a paso** superpuesta: progreso, instrucción grande, detalle,
  tiempo restante, lista de pasos, resaltado del tramo en el mapa,
  siguiente/anterior y finalizar.
- En móvil, el botón "Calcular ruta" queda fijo y el panel se contrae a
  ~42 vh; en escritorio el panel es lateral y la guía va a la derecha.

### 5.3 Iteración móvil "parada cercana + brújula" (2026-10)

Objetivo: que desde Sabaneta (o cualquier punto) el primer pantallazo diga
**una sola cosa**: cuál es tu parada y qué hacer. Sin dos pantallas saturadas.

**Backend (aditivo, sin migraciones):**
- `database/lugares_catalogo.py`: catálogo curado y pequeño de lugares que no
  son nodos del grafo (URU, LUZ, Sabaneta, Paseo Ciencias, hospitales,
  centros comerciales…), con alias y coordenadas de referencia.
- `GET /lugares`: busca por texto sin acentos, devuelve el lugar y sus paradas
  reales más cercanas (PostGIS/haversine) con `distancia_metros` **desde el
  lugar**. Si se envían `lat`/`lon`, añade la distancia desde el usuario.
- Solo se ofrecen paradas rutables (`PARADA_AUTOBUS`, `ESQUINA`). No se mueven
  coordenadas ni se inventan nodos para “acercar” un lugar.
- `tests/test_lugares.py`: catálogo, alias, filtrado y contrato del endpoint.
  Total: **108 tests**.

**GUI (`gui/static/`):**
- **Inicio jerárquico**: al usar el GPS se muestra una tarjeta con la parada
  recomendada, distancia, precisión, minutos a pie y líneas. La acción
  principal cambia según la distancia (“✅ Estoy en esta parada” /
  “🚏 Salgo desde esta parada”); las demás paradas quedan plegadas.
- **Selector por pasos**: para origen primero las paradas cercanas; los
  lugares frecuentes solo aparecen como destino o al escribir. Al elegir un
  lugar se muestra **la parada de bajada** y los metros que faltan caminar.
- **Búsqueda de lugares**: chips de destinos frecuentes y búsqueda con alias;
  se descartan sugerencias cuya parada de bajada sea la misma de salida.
- **Ruta sin saturación**: una tarjeta recomendada, **“BÁJATE EN ESTA PARADA”**,
  **“Camina X m hacia Y”**, un único botón **“▶️ Empezar el viaje”**; avisos
  de seguridad y lista de pasos plegados.
- **Guía a pantalla completa**: paso actual grande, bajada de la línea y
  caminata final; en móvil ocupa toda la pantalla y el botón de caminar se
  adapta (“🧭 Guíame caminando” / “🧭 Guíame al destino”).
- **Modo caminata con brújula**: pantalla completa con flecha, distancia
  restante, giro (“izquierda/derecha”), dirección cardinal y ETA. Usa
  `DeviceOrientationEvent`/`webkitCompassHeading` (permiso iOS en gesto) y
  degrada a norte/dirección cardinal si no hay sensor. Botones **“✅ Ya estoy
  aquí”** (asigna la parada como origen y abre el destino), **“🗺️ Ver en el
  mapa”** y **“Salir”**.
- **Responsive real**: probado a 320×568, 360×640, 390×844, 412×915, 484×885 y
  escritorio; sin desbordes horizontales, áreas táctiles ≥ 44 px y una
  variante de altura corta para que la brújula y las acciones quepan sin
  scroll.

## 6. Cómo abrir / verificar

- **Local**: doble clic en `abrir_trazograph.bat` → `http://127.0.0.1:8000/gui/`.
- **Red local (móvil)**: `abrir_trazograph_red.bat` → `http://TU-IP:8000/gui/`.
- **Tests**: `.\.venv\Scripts\python.exe -m pytest tests/ -q` (108 pasan sin BD).
- **Migraciones**: `python scripts/aplicar_migraciones.py` (opciones `--listar`,
  `--forzar`, `--reiniciar --si`, `--url`).
- **Seguridad**: revisar `INFORME_SEGURIDAD.md` (hallazgos, evidencia y plan de
  remediación antes de usar datos reales en producción).

## 7. Pendientes / ideas siguientes

- **Cerrar los hallazgos de `INFORME_SEGURIDAD.md` antes de producción**:
  autenticación de escrituras, Pase Libre server-side, rotación de la clave de
  Supabase, CORS restringido, *rate limiting* y cotas de entrada.
- Segundo set de tests de integración contra Postgres real (hoy los que tocan
  BD se mockean).
- Reemplazar la heurística de `ai/dynamic_weights.py` por un modelo predictivo
  entrenado con el histórico de `reportes_trafico` / `historial_consultas`.
- Autenticación ligera del asistente si se expone públicamente.
- Retención/anonimización de `historial_consultas` y aviso de privacidad.
- Sustituir `onclick` inline por `addEventListener` para permitir una CSP
  estricta.
