"""
api/routers/catastro.py

Responsabilidad ÚNICA: exponer las lecturas del "catastro" urbano que usa la
GUI (y cualquier cliente): nodos, líneas, tramos con geometría y paradas
flexibles. Toda la lógica de datos vive en `database/catastro_repository.py`.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from api.schemas import (
    LineaOut,
    NodoFlexibleRequest,
    NodoFlexibleResponse,
    NodoOut,
    TramoOut,
)
from database.catastro_repository import (
    listar_lineas,
    listar_nodos,
    listar_nodos_flexibles,
    listar_tramos,
    registrar_nodo_flexible,
)
from database.connection import get_db

router = APIRouter(tags=["catastro"])


@router.get("/nodos", response_model=list[NodoOut])
async def nodos(session: AsyncSession = Depends(get_db)) -> list[NodoOut]:
    """Catálogo completo de nodos (paradas/esquinas) con sus coordenadas."""
    return [NodoOut(**fila) for fila in await listar_nodos(session)]


@router.get("/lineas", response_model=list[LineaOut])
async def lineas(session: AsyncSession = Depends(get_db)) -> list[LineaOut]:
    """Líneas de transporte (bus por puesto) con su tarifa en bolívares."""
    return [LineaOut(**fila) for fila in await listar_lineas(session)]


@router.get("/tramos", response_model=list[TramoOut])
async def tramos(session: AsyncSession = Depends(get_db)) -> list[TramoOut]:
    """Todos los tramos del grafo con geometría, modo y línea asociada."""
    return [TramoOut(**fila) for fila in await listar_tramos(session)]


@router.get("/paradas-flexibles", response_model=list[dict])
async def paradas_flexibles(session: AsyncSession = Depends(get_db)) -> list[dict]:
    """Paradas 'a la voz' reportadas por el público (para dibujarlas en el mapa)."""
    return await listar_nodos_flexibles(session)


@router.post(
    "/nodo-flexible",
    response_model=NodoFlexibleResponse,
    status_code=201,
)
async def crear_nodo_flexible(
    payload: NodoFlexibleRequest,
    session: AsyncSession = Depends(get_db),
) -> NodoFlexibleResponse:
    """Registra una parada informal reportada por un usuario (cualquier punto GPS)."""
    try:
        nuevo = await registrar_nodo_flexible(
            session,
            nombre=payload.nombre,
            lat=payload.lat,
            lon=payload.lon,
            reportado_por=payload.reportado_por,
        )
    except ValueError as exc:  # geometría mal formada
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    await session.commit()
    return NodoFlexibleResponse(**nuevo)