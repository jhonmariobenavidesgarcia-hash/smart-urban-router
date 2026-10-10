"""
database/geo_queries.py

Responsabilidad ÚNICA: consultas espaciales PostGIS (búsqueda por
proximidad). No contiene lógica del solver ni endpoints HTTP.

Usa el operador KNN `<->` (acelerado por índice GiST) para encontrar el
nodo más cercano, y `ST_DWithin` sobre geography para filtrar por radio
en metros (no en grados, que sería incorrecto).
"""

from __future__ import annotations

from typing import Optional, TypedDict

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


class NodoCercanoRow(TypedDict):
    """Fila cruda devuelta por la consulta de nodo más cercano."""

    id: int
    nombre: str
    tipo: str
    lat: float
    lon: float
    distancia_metros: float


_QUERY_NODO_MAS_CERCANO = text(
    """
    SELECT
        id,
        nombre,
        tipo,
        ST_Y(geom) AS lat,
        ST_X(geom) AS lon,
        ST_Distance(
            geom::geography,
            ST_SetSRID(ST_MakePoint(:lon, :lat), 4326)::geography
        ) AS distancia_metros
    FROM nodos
    WHERE ST_DWithin(
        geom::geography,
        ST_SetSRID(ST_MakePoint(:lon, :lat), 4326)::geography,
        :radio_metros
    )
    ORDER BY geom <-> ST_SetSRID(ST_MakePoint(:lon, :lat), 4326)
    LIMIT 1
    """
)


async def nodo_mas_cercano(
    session: AsyncSession,
    lat: float,
    lon: float,
    radio_metros: float = 500.0,
) -> Optional[NodoCercanoRow]:
    """
    Busca el nodo (parada de bus, esquina, etc.) más cercano a una
    coordenada GPS, dentro de un radio máximo en metros.

    Args:
        session: sesión async activa.
        lat: latitud GPS del usuario.
        lon: longitud GPS del usuario.
        radio_metros: radio máximo de búsqueda en metros.

    Returns:
        Diccionario con id, nombre, tipo, lat, lon y distancia_metros, o
        None si no hay ningún nodo dentro del radio indicado.
    """
    resultado = await session.execute(
        _QUERY_NODO_MAS_CERCANO,
        {"lat": lat, "lon": lon, "radio_metros": radio_metros},
    )
    fila = resultado.mappings().first()
    return dict(fila) if fila is not None else None  # type: ignore[return-value]
