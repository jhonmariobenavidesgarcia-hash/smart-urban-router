# CONTEXTO.md — Smart Urban Router (TrazoGraph)

Documento de referencia rápida para retomar el proyecto sin releer todo el
código. Complementa (no reemplaza) al `README.md`.

Última revisión: arquitectura de 4 fases + asistente web + despliegue;
**90 tests automatizados pasando** (`pytest tests/ -q`).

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
| 6 | Tests | `tests/` | 90 pruebas |

Regla de oro: `core/` es puro (sin I/O); `api/` orquesta, no implementa el
algoritmo ni escribe SQL crudo; `gui/` solo consume la API por HTTP.

## 3. Flujo de una consulta de ruta (extremo a extremo)

```
Usuario (navegador, gui/static/app.js)
   │ toca el mapa → GET /nodo-cercano (PostGIS KNN + radio) → parada
   │                     database/geo_queries.py
   │ POST /calcular-ruta { origen_id, destino_id, waypoints[], preferencia_seguridad }
   ▼
api/routers/rutas.py
   │ puntos = [origen, *waypoints, destino]
   │ si len(puntos) > 2 → core.solver.calcular_ruta_multinodo(...)
   │ si no              → core.solver.calcular_ruta(...)
   │ (grafo en RAM vía api/state.py, protegido con asyncio.Lock)
   ▼
api/enrich.py  →  tramos dibujables + tarifa (Bs, un pago por abordaje)
   │              + advertencias/avisos de seguridad
   ▼
Respuesta JSON → app.js dibuja polyline, pasos y resumen
```

El asistente (`POST /asistente`) reutiliza el mismo solver y el grafo en RAM:
detecta la intención por palabras clave, responde la FAQ correspondiente y,
si recibe `origen_id`/`destino_id`, calcula y resume la ruta en lenguaje humano.

## 4. Endpoints principales

| Método | Ruta | Uso |
|--------|------|-----|
| GET  | `/health` | Vida del servicio |
| GET  | `/nodo-cercano` | Parada más cercana (KNN + radio) |
| POST | `/calcular-ruta` | Ruta óptima (soporta `waypoints`) |
| POST | `/actualizar-trafico` | Reporta congestión/clima y recarga el grafo |
| GET  | `/nodos` `/tramos` `/lineas` | Catastro para el mapa |
| GET  | `/estado-red` | Conteos + hora pico + factor ETA |
| POST | `/estimar-tiempo` | ETA con IA local |
| POST | `/reportar-evento`, `/confirmar-reporte`, `/feed-cerca` | Comunidad |
| POST | `/nodo-flexible`, `/solicitar-parada`, `/solicitud-parada/{id}/apoyar` | Participación |
| GET  | `/perfil/{usuario_id}` | Reputación del reportero |
| GET  | `/asistente/faq` · POST `/asistente` | Asistente conversacional |

## 5. Cambios de esta iteración (4 fases)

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

## 6. Cómo abrir / verificar

- **Local**: doble clic en `abrir_trazograph.bat` → `http://127.0.0.1:8000/gui/`.
- **Red local (móvil)**: `abrir_trazograph_red.bat` → `http://TU-IP:8000/gui/`.
- **Tests**: `.\.venv\Scripts\python.exe -m pytest tests/ -q` (90 pasan sin BD).
- **Migraciones**: `python scripts/aplicar_migraciones.py` (opciones `--listar`,
  `--forzar`, `--reiniciar --si`, `--url`).

## 7. Pendientes / ideas siguientes

- Segundo set de tests de integración contra Postgres real (hoy los que tocan
  BD se mockean).
- Reemplazar la heurística de `ai/dynamic_weights.py` por un modelo predictivo
  entrenado con el histórico de `reportes_trafico` / `historial_consultas`.
- Autenticación ligera del asistente si se expone públicamente.
