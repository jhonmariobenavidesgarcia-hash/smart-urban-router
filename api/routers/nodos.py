"""
api/routers/nodos.py

Responsabilidad ÚNICA: exponer las consultas de proximidad de paradas:
  - GET /nodo-cercano    la parada más cercana (compatibilidad / asistente)
  - GET /nodos-cercanos  varias paradas cercanas, para que el usuario elija

Orquesta:
  - database.geo_queries (consulta espacial PostGIS, capa 1)

No contiene lógica del solver ni SQL fuera de `database/geo_queries.py`.
"""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from api.osm_pois import cargar_pois
from api.schemas import LugarBasicoOut, LugarOut, NodoCercanoResponse
from database.connection import get_db
from database.geo_queries import distancia_metros, nodo_mas_cercano, nodos_cercanos
from database.lugares_catalogo import (
    CATEGORIAS,
    buscar_lugares,
    categoria_de,
    listar_lugares,
)

router = APIRouter(tags=["nodos"])

# Solo estos nodos participan en el solver actual. Si una búsqueda por
# proximidad devolviera un punto de interés sin aristas, el usuario no podría
# usarlo como origen/destino; lo descartamos en el catálogo de lugares.
_TIPOS_RUTABLES = {"PARADA_AUTOBUS", "ESQUINA"}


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


@router.get("/nodos-cercanos", response_model=list[NodoCercanoResponse])
async def nodos_alrededor(
    lat: float = Query(..., description="Latitud GPS del usuario."),
    lon: float = Query(..., description="Longitud GPS del usuario."),
    radio_metros: float = Query(
        800.0, gt=0, le=20000, description="Radio máximo de búsqueda en metros."
    ),
    limite: int = Query(
        8, ge=1, le=25, description="Número máximo de paradas a devolver."
    ),
    session: AsyncSession = Depends(get_db),
) -> list[NodoCercanoResponse]:
    """
    Devuelve las paradas más cercanas (de la más próxima a la más lejana)
    dentro del radio indicado. La GUI la usa para que el usuario confirme
    cuál parada es la suya, en vez de asumir la más cercana.

    Si no hay ninguna parada en el radio, devuelve una lista vacía (200).
    """
    filas = await nodos_cercanos(
        session, lat=lat, lon=lon, radio_metros=radio_metros, limite=limite
    )
    return [NodoCercanoResponse(**fila) for fila in filas]


@router.get("/lugares-catalogo", response_model=list[LugarBasicoOut])
async def catalogo_lugares(
    categoria: Optional[str] = Query(
        None,
        description=(
            "Grupo visible en la GUI: UNIVERSIDADES, SALUD, COLEGIOS, "
            "COMPRAS, TERMINALES, VIAS o ZONAS."
        ),
    ),
    texto: str = Query("", max_length=80, description="Filtro opcional por nombre."),
    limite: int = Query(100, ge=1, le=100, description="Máximo de lugares."),
) -> list[LugarBasicoOut]:
    """
    Catálogo de puntos de interés de Maracaibo, sin consultar PostGIS.

    La GUI lo usa para dibujar los POIs en el mapa y para filtrar por
    categoría al instante. La relación con paradas reales sigue en /lugares.
    """
    if categoria and categoria.upper() not in CATEGORIAS:
        return []
    encontrados = listar_lugares(categoria=categoria, texto=texto, limite=limite)
    return [
        LugarBasicoOut(
            id=l["id"],
            nombre=l["nombre"],
            tipo=l["tipo"],
            categoria=categoria_de(l),
            lat=l["lat"],
            lon=l["lon"],
            alias=l["alias"],
            referencia=l["referencia"],
        )
        for l in encontrados
    ]


@router.get("/pois-osm", response_model=list[LugarBasicoOut])
async def pois_osm_recientes() -> list[LugarBasicoOut]:
    """POIs actualizados de OSM para la zona focal de Maracaibo.

    Se usan en el BUSCADOR (nunca se pintan todos en el mapa) y se combinan
    con el catálogo curado. Si Overpass/Nominatim fallan, devuelve [] y la
    GUI sigue funcionando con el catálogo verificado.
    """
    return [LugarBasicoOut(**poi) for poi in await cargar_pois()]


@router.get("/lugares", response_model=list[LugarOut])
async def lugares_conocidos(
    texto: str = Query(
        "",
        max_length=80,
        description=(
            "Nombre o alias del lugar ('URU', 'Sabaneta', 'paseo ciencias'). "
            "Vacío devuelve los lugares destacados."
        ),
    ),
    lat: Optional[float] = Query(
        None, ge=-90.0, le=90.0, description="Latitud del usuario (opcional)."
    ),
    lon: Optional[float] = Query(
        None, ge=-180.0, le=180.0, description="Longitud del usuario (opcional)."
    ),
    limite: int = Query(
        6, ge=1, le=10, description="Número máximo de lugares a devolver."
    ),
    categoria: Optional[str] = Query(
        None,
        description="Filtra por grupo de la GUI (UNIVERSIDADES, SALUD, …).",
    ),
    radio_paradas: float = Query(
        4000.0,
        gt=0,
        le=12000,
        description="Radio para buscar paradas alrededor de cada lugar.",
    ),
    session: AsyncSession = Depends(get_db),
) -> list[LugarOut]:
    """
    Busca lugares cotidianos que no son nodos del grafo y los relaciona con
    sus paradas reales más cercanas.

    La GUI usa esta respuesta para decir, por ejemplo:

        "URU: bájate en la parada X y camina 120 m hacia la universidad".

    No inventa paradas: las obtiene con la misma consulta espacial PostGIS que
    `/nodos-cercanos`. Si no hay paradas en el radio, el lugar se devuelve con
    `paradas: []` para que la interfaz lo explique.
    """
    if categoria and categoria.upper() not in CATEGORIAS:
        return []
    encontrados = buscar_lugares(texto, limite=limite, categoria=categoria)
    if not encontrados:
        return []

    respuesta: list[LugarOut] = []
    for lugar in encontrados:
        filas = await nodos_cercanos(
            session,
            lat=lugar["lat"],
            lon=lugar["lon"],
            radio_metros=radio_paradas,
            limite=8,
        )
        paradas = [
            NodoCercanoResponse(**fila)
            for fila in filas
            if fila["tipo"] in _TIPOS_RUTABLES
        ][:3]

        distancia_usuario = None
        if lat is not None and lon is not None:
            distancia_usuario = distancia_metros(
                lat, lon, lugar["lat"], lugar["lon"]
            )

        respuesta.append(
            LugarOut(
                id=lugar["id"],
                nombre=lugar["nombre"],
                tipo=lugar["tipo"],
                categoria=categoria_de(lugar),
                lat=lugar["lat"],
                lon=lugar["lon"],
                alias=lugar["alias"],
                referencia=lugar["referencia"],
                distancia_metros=distancia_usuario,
                paradas=paradas,
            )
        )
    return respuesta
