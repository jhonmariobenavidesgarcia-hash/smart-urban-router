"""
database/geo_queries.py

Responsabilidad ÚNICA: consultas espaciales PostGIS (búsqueda por
proximidad). No contiene lógica del solver ni endpoints HTTP.

Usa el operador KNN `<->` (acelerado por índice GiST) para encontrar el
nodo más cercano, y `ST_DWithin` sobre geography para filtrar por radio
en metros (no en grados, que sería incorrecto).
"""

from __future__ import annotations

from math import asin, cos, radians, sin, sqrt
from typing import List, Optional, TypedDict

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


def distancia_metros(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Distancia geodésica aproximada (haversine) entre dos puntos WGS84."""
    radio_tierra = 6_371_000.0
    d_lat = radians(lat2 - lat1)
    d_lon = radians(lon2 - lon1)
    a = (
        sin(d_lat / 2) ** 2
        + cos(radians(lat1)) * cos(radians(lat2)) * sin(d_lon / 2) ** 2
    )
    return 2 * radio_tierra * asin(sqrt(a))


class NodoCercanoRow(TypedDict):
    """Fila cruda devuelta por la consulta de nodo más cercano."""

    id: int
    nombre: str
    tipo: str
    lat: float
    lon: float
    distancia_metros: float


_SELECCION_NODO_CERCANO = """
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
"""

_QUERY_NODO_MAS_CERCANO = text(_SELECCION_NODO_CERCANO + " LIMIT 1")

_QUERY_NODOS_CERCANOS = text(_SELECCION_NODO_CERCANO + " LIMIT :limite")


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


async def nodos_cercanos(
    session: AsyncSession,
    lat: float,
    lon: float,
    radio_metros: float = 800.0,
    limite: int = 8,
) -> List[NodoCercanoRow]:
    """
    Devuelve las paradas/nodos más cercanos a una coordenada, ordenados por
    distancia y limitados por un radio en metros.

    La GUI la usa para que el usuario ELIJA la parada correcta cuando toca el
    mapa o pide su ubicación, en lugar de aceptar en silencio la más cercana
    (que puede estar a más de un kilómetro y ser la equivocada).
    """
    resultado = await session.execute(
        _QUERY_NODOS_CERCANOS,
        {
            "lat": lat,
            "lon": lon,
            "radio_metros": radio_metros,
            "limite": limite,
        },
    )
    return [dict(fila) for fila in resultado.mappings().all()]  # type: ignore[misc]
