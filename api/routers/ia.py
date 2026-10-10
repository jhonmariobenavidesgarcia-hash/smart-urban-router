"""
api/routers/ia.py

Responsabilidad ÚNICA: exponer la IA nativa del sistema:
  - GET  /estado-red   -> panel de estado (conteo del grafo + hora pico + factor)
  - POST /estimar-tiempo -> ETA estimada con IA local (sin nube, sin Google)
Cálculos puros en `ai/prediccion.py`; solver y grafo desde `api/state.py`.
"""

from __future__ import annotations

import time
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from ai.prediccion import estimar_factor, resumen_estado_red
from api.schemas import (
    EstadoRedResponse,
    EstimarTiempoRequest,
    EstimarTiempoResponse,
)
from api.state import graph_cache
from core.solver import DesopoPapeSolver
from database.catastro_repository import contar_red
from database.connection import get_db
from database.social_repository import contar_reportes_activos

router = APIRouter(tags=["ia"])


@router.get("/estado-red", response_model=EstadoRedResponse)
async def estado_red(session: AsyncSession = Depends(get_db)) -> EstadoRedResponse:
    """Panel de estado de la red: tamaño del grafo + hora pico + factor sugerido."""
    conteos = await contar_red(session)
    reportes_activos = await contar_reportes_activos(session)
    ahora = datetime.now()
    resumen = resumen_estado_red(
        total_nodos=conteos["nodos"],
        total_tramos=conteos["tramos"],
        total_lineas=conteos["lineas"],
        total_paradas_flexibles=conteos["paradas_flexibles"],
        hora=ahora.hour,
        dia_semana=ahora.weekday(),
        total_reportes_activos=reportes_activos,
        total_zonas_precaucion=conteos.get("zonas_precaucion", 0),
    )
    return EstadoRedResponse(**resumen)


@router.post("/estimar-tiempo", response_model=EstimarTiempoResponse)
async def estimar_tiempo(payload: EstimarTiempoRequest) -> EstimarTiempoResponse:
    """
    Estima el tiempo total de viaje aplicando la IA nativa sobre el tiempo
    base del solver. Sin hora/día enviados, usa la hora local del servidor.
    """
    grafo = await graph_cache.get()
    solver = DesopoPapeSolver(grafo)
    inicio = time.perf_counter()
    resultado = solver.calcular_ruta(payload.origen_id, payload.destino_id)
    tiempo_respuesta_ms = round((time.perf_counter() - inicio) * 1000, 3)
    del tiempo_respuesta_ms  # reservado para logs/métricas

    if not resultado.encontrada:
        raise HTTPException(
            status_code=404,
            detail=(
                f"No existe una ruta desde el nodo {payload.origen_id} "
                f"hasta el nodo {payload.destino_id}."
            ),
        )

    ahora = datetime.now()
    hora = payload.hora if payload.hora is not None else ahora.hour
    dia_semana = (
        payload.dia_semana if payload.dia_semana is not None else ahora.weekday()
    )
    factor = estimar_factor(nivel_congestion=0.0, clima="despejado", hora=hora, dia_semana=dia_semana)

    return EstimarTiempoResponse(
        encontrada=True,
        origen_id=payload.origen_id,
        destino_id=payload.destino_id,
        tiempo_base_min=round(resultado.distancia_total_min, 2),
        factor_estimado=factor,
        eta_estimada_min=round(resultado.distancia_total_min * factor, 2),
    )