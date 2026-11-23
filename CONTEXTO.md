# CONTEXTO.md — Smart Urban Router (TrazoGraph)

Documento de referencia rápida para retomar el proyecto sin releer todo el
código. Complementa (no reemplaza) al `README.md`.

Última revisión: arquitectura de 4 fases + asistente web + despliegue +
navegación sobre el mapa con GPS en vivo + POIs de OSM para el buscador +
origen fijable en el mapa;
**176 tests automatizados pasando** (`pytest tests/ -q`).

> Nota histórica: la sección 5.3 describe la antigua iteración de la brújula,
> ya retirada. La guía actual se hace sobre el mapa (sección 5.4).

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
| 6 | Tests | `tests/` | 176 pruebas |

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
  Total: **176 tests**.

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

### 5.4 Navegación sobre mapa y cartografía actualizada (2026-11)

- **La guía ocurre sobre el mapa**: ruta resaltada al 100 %, tramo actual,
  cursor 🟢 con GPS en vivo (`watchPosition`), proyección al tramo, detección
  de desvío, pausa, cambio de modo y foco visual. Se retiraron el modal de
  brújula, los puntos N/S/E/O y el botón “Guíame”.
- **Mapa limpio**: al calcular o navegar, `#hoja` se oculta en escritorio y el
  grafo general baja a `opacity: 0.1`; solo la ruta elegida y el cursor quedan
  al 100 % (`body.ruta-activa` / `body.nav-activa`).
- **Cartografía**: tiles de OpenStreetMap estándar, sin API key, con fallback
  automático a HOT y openstreetmap.de ante `tileerror` o 8 s sin respuesta.
  CARTO Positron se retiró porque empezó a devolver “API KEY REQUIRED”. El
  borde oscuro de las líneas y la sombra de los pines mantienen el contraste.
  Catálogo curado ampliado con Sabaneta, Av. Sabaneta, Calle 100a, Villa Metro,
  El Guayabal, Av. 19B/20.
- **POIs recientes de OSM**: `GET /pois-osm` consulta Overpass con fallback a
  Nominatim (caché 6 h, filtro estricto por `class`/`type` y nombre propio).
  Solo alimentan el buscador (`soloBusqueda`), no se pintan en el mapa.
- **Origen exacto**: arrastrar el pin 🟢 o “📌 Fijar origen en el mapa” guarda
  `estado.origenPunto` y recalcula subida, caminata inicial por calles reales
  (`rutaPeatonal()`) y ruta. En PC se muestra el `accuracy` y se avisa si la
  ubicación es aproximada (≥ 150 m).
- **Sin líneas falsas**: ningún tramo a pie de 2 puntos; si falla el
  enrutamiento se muestra un aviso en vez de una recta.

### 5.5 Verificación del backend y arreglos de visualización (2026-11)

- **Backend real verificado**: `GET /health` → 200 `{"status":"ok"}`,
  `/docs` → 200, `/lugares-catalogo` → 200, `/pois-osm` → 200. `/red` y
  `/estado` no están definidos (404 esperado). CORS configurado en `api/main.py`;
  la URL base sale de `config.js` (mismo origen en local/LAN, túnel en Netlify).
- **`POST /calcular-ruta` 27 → 53** (La Limpia, esq. 2 → LUZ): 200 con
  `nodos_ruta=[27,25,41,49,53]`, modos `PIE, AUTOBUS, AUTOBUS, AUTOBUS`,
  4 tramos con **2 vértices cada uno** (rectas esquemáticas del solver), 36,2 min,
  **3 abordajes = 600 Bs (US$ 1,50)** a la tarifa legal de US$ 0,50 por persona
  (antes la demo decía 1,85 Bs porque cada línea tenía un valor arbitrario),
  `advertencias=[]`. El backend **no envía `pasos`**: los 5 pasos se
  construyen en el frontend (`construirPasos()`). La geometría calle por calle
  se añade en el cliente con el grafo OSM propio, no viene en la respuesta.
- **Acceso y avisos**: la GUI exige login de demostración (`demo` /
  `trazograph2026`) y solo carga `app.js` después de validarlo en `POST /login`.
  Se retiró el registro de actividad descargable del cliente. Si falla la API
  aparece el chip **🔌 Backend sin conexión** y un aviso en el panel; nunca se
  usan datos mock ni se dibuja una ruta incompleta. El diagnóstico se hace con
  el `X-Request-ID` de los logs del servidor.
- **Menú de usuario vs. consulta**: `usuario.js` distingue invitado, cuenta
  guardada en el equipo y sesión iniciada. La navbar de `index.html` (`landing.js`)
  y el menú de `app.html` cambian en consecuencia: el invitado ve paradas/rutas;
  el usuario ve avatar, cuenta, boleto QR, viajes y reputación. Se puede crear
  usuario desde `?crear=1`, sin campo "Usuario" ni botones de relleno. Los
  usuarios viven en `trazograph_usuarios_v1` (huellas, no texto).
- **Precios de la landing conectados**: `config.js` es la única fuente de
  tarifas y planes; `landing.js` pinta todos los importes visibles y el modal
  genera el selector de planes desde ahí. El pase emitido guarda `plan`, `bs` y
  `dias` en `trazograph_pase`, así que el QR comprado en la portada aparece con
  su plan y vigencia correctos en `cuenta.js`.
- **Cuenta y boleto (demo)**: `☰ → 🎫 Mi cuenta y boleto` reúne datos personales
  (nombres, apellidos, cédula opcional, teléfono y correo de verificación),
  planes (Bs 9.500 / 25.650 / 91.200) y el historial de viajes. El QR se
  muestra directamente y reutiliza `trazograph_pase` de la landing.
  Sin plan el abordaje se paga a contado (US$ 0,50 / Bs 200): no se exonera
  ni se prohíbe subir. Con pase se muestra el QR y cuesta Bs 0.
- **Lazo azul eliminado**: la caminata usa Dijkstra con estado de rumbo
  (8 sectores) y las conexiones sintéticas entre calles cuestan `factor: 3`
  en el perfil peatonal. En el caso 27→25 pasó de 656 m con giro de 114° y
  retroceso de 12 m a **729 m sin retrocesos ni giros > 100°**, sobre Calles
  100a / Av. Don Manuel Belloso / Av. 45. El servicio OSRM peatonal sigue
  descartado porque mete el Distribuidor Sabaneta (1,5 km).
- **Trazo de bus anclado**: `pintarMarcadoresDeParadas()` coloca 🚏 subida,
  🔄 transbordos y ⬇️ bajada exactamente en los extremos de las polilíneas
  dibujadas (25 → 41 → 49 → 53), antes de LUZ. Los extremos de los 4 tramos
  coinciden con los nodos del backend, sin cortes.
- **Tarjeta clicable**: `#btn-ver-detalle` abre el panel de rutas centrado en
  `#paso-actual` y deja visible **Iniciar navegación**; `#detalle-pasos` queda
  plegado. El botón ✕ sigue ocultando la tarjeta sin abrir nada.

### 5.6 Flujo de navegación y mensajes (2026-11)

- **Sin toast rojo peatonal**: `prepararRutaPie()` ya no provoca *“No se pudo
  calcular la ruta a pie”*. `caminoPeatonalRed()` reintenta el `snap` con radios
  130/220/340/500 m sobre la red OSM; si sigue sin geometría, `rutaPeatonal()`
  usa como respaldo la geometría calle por calle ya verificada de la ruta de bus
  (`recortarGeometria()`). Solo en el caso extremo de no existir ninguna
  geometría real se muestra un aviso inline ámbar (`#aviso-pie`) y se reintenta
  automáticamente a los 2,5 s (`reintentarRutaPie()`), conservando la ruta en
  bus. Nunca se dibuja una recta de 2 puntos.
- **Nombres de vía limpios**: `nombreViaLegible()` descarta la etiqueta
  sintética `conexión peatonal` de las aristas del grafo; el primer tramo
  muestra la calle real (p. ej. **Calle 100a**).
- **Paso actual protagonista**: `construirPasos()` marca el primer tramo PIE con
  `esCaminataInicial`, `paradaNombre` y `lineaNombre`. Al arrancar, el banner
  dice **“Estoy caminando hacia la parada La Limpia (Ruta LA LIMPIA)”**, la
  segunda línea indica *“Por Calle 100a · 729 m restantes”* y el contador
  grande muestra la distancia viva del paso. La lista completa de pasos sigue
  en `<details>` cerrado, tanto en el panel como en la barra inferior.
- **ETA sin botón**: eliminados `#btn-estimar` y `estimarEta()`. El resumen
  muestra `Tiempo total · Llegas a las HH:MM` calculado con la misma fuente de
  verdad que la barra de navegación.
- **QA real (navegador, 27 → 53)**: banner `Estoy caminando hacia la parada La
  Limpia (Ruta LA LIMPIA)` / `Por Calle 100a · 729 m restantes` / `729 m`;
  `detalle-pasos.open = false`, `nav-pasos.open = false`, sin `#btn-estimar`,
  resumen con llegada estimada, y modo **A pie** calculado sin toast de error.
  `node --check` OK y `pytest tests/ -q` → 150 passed.

### 5.7 Orientación del usuario y cartografía limpia (2026-11)

- **Cono de dirección en el punto azul**: `iconoYo(grados)` pinta un triángulo
  semitransparente girado sobre el punto azul (`#1A73E8`), estilo Google Maps.
  `rumboUsuarioActual()` decide el ángulo por prioridad: brújula del dispositivo
  (`deviceorientationabsolute` / `webkitCompassHeading`; se ignora el `alpha`
  relativo), `heading` del GPS, rumbo deducido del desplazamiento entre lecturas
  (> 2 m), rumbo de la proyección sobre la polilínea y, por último, rumbo al
  siguiente vértice del paso. `instalarOrientacion()` se registra una sola vez al
  arrancar, sin pedir permisos de forma agresiva; el cono orienta también antes
  de iniciar la navegación.
- **Un solo marcador**: `pintarMiUbicacion()` reutiliza el marker y actualiza el
  círculo de precisión en vez de `clearLayers()` en cada lectura GPS. Se eliminó
  la flecha `➤` independiente (`cursor-nav`), que se superponía y parpadeaba.
- **Sin ramales azules**: `caminoMinimoEnGrafo()` conecta el punto snappeado con
  cada extremo de la vía usando la fracción real de la arista (`t` y `1 - t`)
  en vez de la recta al vértice; además solo dibuja el empalme desde la
  coordenada exacta cuando mide ≤ 30 m (con `snap` de 340/500 m esa diagonal era
  la cola visible). `limpiarPolilinea()` quita vértices repetidos y segmentos
  casi nulos en tramos, geometrías de respaldo y trazos de navegación.
  `recortarGeometria()` recorre al revés el trozo cuando el respaldo viene en
  sentido inverso (antes intercambiaba índices y dibujaba un lazo).
  `dibujarRuta()` no superpone el acceso inicial/final cuando el tramo PIE ya
  cubre esa caminata (modo “solo a pie”).
- **Cartografía de Maracaibo**: `lugaresDelSelector()` pone primero el
  diccionario local curado (Sabaneta, Av. Sabaneta, Calle 100a, El Guayabal…)
  y luego deduplica los resultados del backend. Las avenidas, sectores y zonas
  ya no se pintan como íconos: siguen en el buscador y en las etiquetas de ruta.
  `pintarPOIs()` solo muestra referentes de universidades, salud, terminales y
  compras: 18 cerca del centro sin ruta y 8 cerca del destino con ruta (antes
  había 61 marker compitiendo con el trazo). Se filtran además cualquier POI de
  estacionamiento propio.
- **Iconos “P” del raster**: provienen de los tiles de OSM, no de la capa de
  POIs de la app; no se pueden ocultar por elemento sin un estilo vectorial con
  clave. Con ruta calculada o navegación activa se baja el peso del tile pane
  (`opacity: .88; saturate(.82)`) para que esos iconos no compitan con el trazo,
  manteniendo los tres proveedores sin API key y su fallback automático.
- **QA (navegador, 27 → 53)**: cono `rotate(90deg)` al fijar rumbo, `rotate(135deg)`
  con `webkitCompassHeading`, `rotate(42deg)` con GPS `heading` y `rotate(71.9deg)`
  por proyección al navegar; un solo `.punto-yo` y un solo `.cono-yo`, cero
  `.cursor-nav`. Tramo PIE de 21 vértices, 726 m, 0 duplicados, 0 retrocesos,
  giro máximo 94°. POIs 18 → 8 al calcular ruta; “Limpiar” deja 0 líneas de ruta
  y 18 POIs. `node --check` OK y `pytest tests/ -q` → 150 passed.

## 6. Cómo abrir / verificar

- **Local**: doble clic en `abrir_trazograph.bat` → `http://127.0.0.1:8000/gui/`.
- **Red local (móvil)**: `abrir_trazograph_red.bat` → `http://TU-IP:8000/gui/`.
- **Tests**: `.\.venv\Scripts\python.exe -m pytest tests/ -q` (150 pasan sin BD).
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
