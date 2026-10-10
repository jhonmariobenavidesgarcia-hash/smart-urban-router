"""
api/routers/nodos.py

Responsabilidad ÚNICA: exponer GET /nodo-cercano. Orquesta:
  - database.geo_queries (consulta espacial PostGIS, capa 1)

No contiene lógica del solver ni SQL fuera de `database/geo_queries.py`.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from api.schemas import NodoCercanoResponse
from database.connection import get_db
from database.geo_queries import nodo_mas_cercano

router = APIRouter(tags=["nodos"])


@router.get("/nodo-cercano", response_model=NodoCercanoResponse)
async def nodo_cercano(
    lat: float = Query(..., description="Latitud GPS del usuario."),
    lon: float = Query(..., description="Longitud GPS del usuario."),
    radio_metros: float = Query(
        500.0, gt=0, description="Radio máximo de búsqueda en metros."
    ),
    session: AsyncSession = Depends(get_db),
) -> NodoCercanoResponse:
    """
    Encuentra el nodo (parada de bus, esquina, etc.) más cercano a una
    coordenada GPS, dentro del radio indicado.
    """
    fila = await nodo_mas_cercano(session, lat=lat, lon=lon, radio_metros=radio_metros)

    if fila is None:
        raise HTTPException(
            status_code=404,
            detail=(
                f"No se encontró ningún nodo dentro de {radio_metros} m "
                f"de ({lat}, {lon})."
            ),
        )

    return NodoCercanoResponse(**fila)
