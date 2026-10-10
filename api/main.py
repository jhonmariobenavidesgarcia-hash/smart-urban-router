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

from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse
from fastapi.staticfiles import StaticFiles

from api.routers import asistente, catastro, ia, nodos, rutas, social, trafico
from api.state import graph_cache
from config.settings import get_settings
from database.connection import cargar_grafo_desde_bd, cerrar_conexiones


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """
    Startup: carga el grafo completo (tabla `tramos`) a RAM una sola vez.
    Shutdown: cierra limpiamente el pool de conexiones a PostgreSQL.
    """
    grafo_inicial = await cargar_grafo_desde_bd()
    await graph_cache.set(grafo_inicial)

    yield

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
)


@app.get("/health", tags=["health"])
async def health_check() -> dict[str, str]:
    """Endpoint de verificación de vida del servicio (para monitoreo/uptime)."""
    return {"status": "ok"}


@app.get("/", include_in_schema=False)
async def ir_a_la_gui() -> RedirectResponse:
    """Punto de entrada humano: redirige a la interfaz gráfica."""
    return RedirectResponse(url="/gui/")


# GUI (prototipo) — carpeta de estáticos con Leaflet + OpenStreetMap (libres).
_GUI_DIR = Path(__file__).resolve().parent.parent / "gui" / "static"
app.mount("/gui", StaticFiles(directory=_GUI_DIR, html=True), name="gui")
