"""
api/routers/trafico.py

Responsabilidad ÚNICA: exponer POST /actualizar-trafico. Orquesta:
  - database.traffic_repository   (persistencia, capa 1)
  - ai.dynamic_weights             (cálculo del factor, capa 3)
  - api.state.graph_cache          (invalidación/recarga del grafo, capa 4)

No contiene el algoritmo de rutas ni SQL crudo (eso vive en `database`).
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from ai.dynamic_weights import actualizar_peso_dinamico
from api.schemas import ActualizarTraficoRequest, ActualizarTraficoResponse
from api.state import graph_cache
from database.connection import cargar_grafo_desde_bd, get_db
from database.traffic_repository import (
    actualizar_peso_dinamico_tramo,
    obtener_tramo,
    registrar_reporte_trafico,
)

router = APIRouter(tags=["trafico"])


@router.post("/actualizar-trafico", response_model=ActualizarTraficoResponse)
async def actualizar_trafico(
    payload: ActualizarTraficoRequest,
    session: AsyncSession = Depends(get_db),
) -> ActualizarTraficoResponse:
    """
    Registra una condición de tráfico/clima sobre un tramo, recalcula su
    `peso_dinamico` (capa de IA) y recarga el grafo en RAM para que el
    siguiente `/calcular-ruta` use el dato actualizado.
    """
    tramo = await obtener_tramo(session, payload.tramo_id)
    if tramo is None:
        raise HTTPException(
            status_code=404, detail=f"El tramo {payload.tramo_id} no existe."
        )

    nuevo_factor = await actualizar_peso_dinamico(
        tramo_id=payload.tramo_id,
        nivel_congestion=payload.nivel_congestion,
        clima=payload.clima,
    )

    await registrar_reporte_trafico(
        session,
        tramo_id=payload.tramo_id,
        nivel_congestion=payload.nivel_congestion,
        clima=payload.clima,
        factor_velocidad=nuevo_factor,
    )
    await actualizar_peso_dinamico_tramo(session, payload.tramo_id, nuevo_factor)
    await session.commit()

    # El cambio recién persistido debe reflejarse en el grafo servido en RAM.
    grafo_actualizado = await cargar_grafo_desde_bd()
    await graph_cache.set(grafo_actualizado)

    return ActualizarTraficoResponse(
        tramo_id=payload.tramo_id,
        peso_dinamico_actualizado=nuevo_factor,
        grafo_recargado=True,
    )
