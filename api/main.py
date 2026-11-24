"""
api/main.py

Responsabilidad ÚNICA: ensamblar la aplicación FastAPI (capa 4) —
lifespan (startup/shutdown) y montaje de routers. No contiene SQL crudo
ni lógica del algoritmo; solo orquesta lo que ya vive en `core`,
`database` y `ai`.

Rutas expuestas (una por archivo en `api/routers/`):
    POST /calcular-ruta       -> api/routers/rutas.py
    POST /actualizar-trafico  -> api/routers/trafico.py
    GET  /nodo-cercano        -> api/routers/nodos.py
    GET  /health              -> verificación de vida del servicio

Para correr localmente:
    uvicorn api.main:app --reload --host 0.0.0.0 --port 8000
"""

from __future__ import annotations

import logging
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator

from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text

from api.routers import (
    asistente,
    auth,
    catastro,
    cuentas,
    ia,
    nodos,
    rutas,
    social,
    trafico,
)
from api.state import graph_cache
from config.settings import get_settings
from database.connection import (
    AsyncSessionLocal,
    cargar_grafo_desde_bd,
    cerrar_conexiones,
    engine,
)
from database.inicializacion import asegurar_tabla_usuarios

logger = logging.getLogger("trazograph.api")

# Solo se comprueba la BD en /health cuando el lifespan terminó de arrancar.
# ASGITransport (tests) no ejecuta el lifespan; ahí se conserva el contrato
# histórico {"status": "ok"} sin tocar PostgreSQL.
_startup_ok = False


def _configurar_logging(nivel: str) -> None:
    """
    Logging estructurado y legible en los logs de Railway.

    Cada línea incluye fecha ISO, nivel, logger y el mensaje con pares
    clave=valor (request_id, método, ruta, estado, duración). Se silencia el
    access log por defecto de uvicorn para no duplicar cada petición.
    """
    logging.basicConfig(
        level=getattr(logging, nivel.upper(), logging.INFO),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
        datefmt="%Y-%m-%dT%H:%M:%S%z",
        force=True,
    )
    logging.getLogger("uvicorn.access").setLevel(logging.WARNING)


_configurar_logging(get_settings().log_level)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """
    Startup: carga el grafo completo (tabla `tramos`) a RAM una sola vez.
    Shutdown: cierra limpiamente el pool de conexiones a PostgreSQL.
    """
    global _startup_ok
    _startup_ok = False
    inicio = time.perf_counter()
    try:
        # La tabla de cuentas se crea sola si falta, sin tocar las existentes.
        await asegurar_tabla_usuarios(engine)
        grafo_inicial = await cargar_grafo_desde_bd()
        await graph_cache.set(grafo_inicial)
        _startup_ok = True
        logger.info(
            "startup grafo_cargado nodos=%d aristas=%d duracion_ms=%.1f",
            len(grafo_inicial),
            sum(len(a) for a in grafo_inicial.values()),
            (time.perf_counter() - inicio) * 1000,
        )
    except Exception:
        logger.exception("startup error_cargando_grafo duracion_ms=%.1f", (time.perf_counter() - inicio) * 1000)
        raise

    yield

    _startup_ok = False
    logger.info("shutdown cerrando_pool_bd")
    await cerrar_conexiones()


app = FastAPI(
    title="Smart Urban Router",
    description=(
        "Motor D'Esopo-Pape para rutas óptimas peatonales + transporte "
        "público, sobre grafos urbanos dispersos con PostGIS. "
        "Edición Maracaibo (Venezuela): líneas de bus por puesto, tarifas, "
        "paradas flexibles e IA nativa sin nube."
    ),
    version="0.3.0",
    lifespan=lifespan,
)

app.include_router(auth.router)
app.include_router(cuentas.router)
app.include_router(cuentas.auth_router)
app.include_router(rutas.router)
app.include_router(trafico.router)
app.include_router(nodos.router)
app.include_router(catastro.router)
app.include_router(ia.router)
app.include_router(social.router)
app.include_router(asistente.router)

# CORS: permite que la GUI servida aparte (Netlify, localhost:5173, etc.)
# consuma la API en otro dominio/puerto. Configurable por CORS_ORIGINS en .env.
_settings = get_settings()
app.add_middleware(
    CORSMiddleware,
    allow_origins=_settings.cors_origins_list,
    allow_credentials=_settings.cors_allow_credentials,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Request-ID"],
    max_age=600,
)


@app.middleware("http")
async def registrar_peticion(request: Request, call_next):
    """
    Log de CADA petición HTTP: método, ruta, query, estado, duración, cliente
    y un `request_id` que también se devuelve en la cabecera `X-Request-ID`.

    La GUI envía su propio `X-Request-ID`; así un fallo visto en el navegador
    se puede cruzar con la línea exacta de los logs de Railway.
    """
    request_id = request.headers.get("x-request-id") or uuid.uuid4().hex[:12]
    request.state.request_id = request_id
    inicio = time.perf_counter()
    query = request.url.query
    if len(query) > 400:
        query = query[:400] + "…"

    try:
        response = await call_next(request)
    except Exception:
        logger.error(
            "peticion id=%s metodo=%s ruta=%s query=%s estado=500 duracion_ms=%.1f cliente=%s (ver traza en error_no_controlado)",
            request_id,
            request.method,
            request.url.path,
            query or "-",
            (time.perf_counter() - inicio) * 1000,
            request.client.host if request.client else "-",
        )
        raise

    duracion_ms = (time.perf_counter() - inicio) * 1000
    response.headers["X-Request-ID"] = request_id
    logger.log(
        logging.WARNING if response.status_code >= 400 else logging.INFO,
        "peticion id=%s metodo=%s ruta=%s query=%s estado=%d duracion_ms=%.1f cliente=%s",
        request_id,
        request.method,
        request.url.path,
        query or "-",
        response.status_code,
        duracion_ms,
        request.client.host if request.client else "-",
    )
    return response


@app.exception_handler(Exception)
async def error_no_controlado(request: Request, exc: Exception) -> JSONResponse:
    """Convierte cualquier excepción no prevista en un 500 con `request_id`."""
    request_id = getattr(request.state, "request_id", "-")
    logger.exception(
        "error_no_controlado id=%s metodo=%s ruta=%s",
        request_id,
        request.method,
        request.url.path,
    )
    return JSONResponse(
        status_code=500,
        content={
            "detail": "Error interno del servidor. Comparte el request_id con soporte.",
            "request_id": request_id,
        },
    )


async def verificar_base_de_datos() -> bool:
    """Comprobación real de PostgreSQL. Aislada para poder mockearla en tests."""
    async with AsyncSessionLocal() as session:
        await session.execute(text("SELECT 1"))
    return True


@app.get("/health", tags=["health"])
async def health_check(response: Response) -> dict[str, str]:
    """Verificación de vida: el proceso responde **y** la BD sigue accesible.

    En producción (lifespan ejecutado) un fallo de PostgreSQL devuelve 503 en
    vez del engañoso `{"status":"ok"}`. La respuesta de éxito no cambia.
    """
    if _startup_ok:
        try:
            await verificar_base_de_datos()
        except Exception:
            logger.exception("health base_de_datos_no_disponible")
            response.status_code = 503
            return {"status": "error", "detail": "Base de datos no disponible"}
    return {"status": "ok"}


@app.get("/", include_in_schema=False)
async def ir_a_la_gui() -> RedirectResponse:
    """Punto de entrada humano: redirige a la interfaz gráfica."""
    return RedirectResponse(url="/gui/")


# GUI (prototipo) — carpeta de estáticos con Leaflet + OpenStreetMap (libres).
_GUI_DIR = Path(__file__).resolve().parent.parent / "gui" / "static"
app.mount("/gui", StaticFiles(directory=_GUI_DIR, html=True), name="gui")
