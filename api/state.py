"""
api/state.py

Responsabilidad ÚNICA: mantener el `Grafo` cargado en RAM y protegerlo
con un lock async, para que múltiples requests concurrentes de FastAPI
puedan leerlo sin condiciones de carrera, y para poder recargarlo cuando
`/actualizar-trafico` cambia un `peso_dinamico`.

No contiene lógica del solver ni acceso a BD: solo cachea lo que
`database.connection.cargar_grafo_desde_bd()` le entrega.
"""

from __future__ import annotations

import asyncio

from core.models import Grafo


class GraphCache:
    """Contenedor async-safe del grafo urbano actualmente en memoria."""

    def __init__(self) -> None:
        self._grafo: Grafo = {}
        self._lock = asyncio.Lock()
        self._cargado = False

    async def set(self, grafo: Grafo) -> None:
        """Reemplaza el grafo en RAM (usado al iniciar y tras cada recarga)."""
        async with self._lock:
            self._grafo = grafo
            self._cargado = True

    async def get(self) -> Grafo:
        """Devuelve el grafo actual. Lanza error si aún no fue cargado."""
        async with self._lock:
            if not self._cargado:
                raise RuntimeError(
                    "El grafo aún no fue cargado. "
                    "Verifica que el evento de startup de FastAPI se ejecutó."
                )
            return self._grafo


# Instancia única compartida por toda la aplicación (singleton de módulo).
graph_cache = GraphCache()
