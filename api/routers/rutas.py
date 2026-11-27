"""
api/routers/rutas.py

Responsabilidad ÚNICA: exponer POST /calcular-ruta. Orquesta:
  - api.state.graph_cache      (grafo en RAM, capa 4)
  - core.solver.DesopoPapeSolver (algoritmo, capa 2)
  - database.consultas_repository (auditoría opcional, capa 1)

No contiene SQL crudo ni lógica del algoritmo.
"""

from __future__ import annotations

import logging
import time

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from api.enrich import (
    TARIFA_PASAJE_USD,
    advertencias_seguridad,
    construir_tramos_ruta,
    contar_abordajes,
)
from api.schemas import CalcularRutaRequest, CalcularRutaResponse, TramoRutaOut
from api.seguridad_cuentas import hash_token
from api.state import graph_cache
from core.solver import DesopoPapeSolver
from database.catastro_repository import detalle_tramos
from database.connection import get_db, get_session
from database.consultas_repository import registrar_consulta
from database.cuentas_repository import buscar_por_token_hash, registrar_evento

logger = logging.getLogger("trazograph.rutas.auditoria")
router = APIRouter(tags=["rutas"])


async def _registrar_consulta_en_bg(
    usuario_id: int,
    origen_nodo_id: int,
    destino_nodo_id: int,
    tiempo_respuesta_ms: float,
) -> None:
    """Tarea de background: no debe bloquear ni afectar la respuesta al cliente."""
    async with get_session() as session:
        await registrar_consulta(
            session,
            usuario_id=usuario_id,
            origen_nodo_id=origen_nodo_id,
            destino_nodo_id=destino_nodo_id,
            tiempo_respuesta_ms=tiempo_respuesta_ms,
        )


@router.post("/calcular-ruta", response_model=CalcularRutaResponse)
async def calcular_ruta(
    payload: CalcularRutaRequest,
    background_tasks: BackgroundTasks,
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> CalcularRutaResponse:
    """
    Calcula la ruta óptima (a pie + transporte público) entre dos nodos
    usando el grafo actualmente en RAM. La respuesta incluye el detalle por
    tramo (geometría + línea + tarifa) para la GUI.
    """
    inicio = time.perf_counter()

    grafo = await graph_cache.get()
    solver = DesopoPapeSolver(grafo)

    # Enrutado multinodo: si hay vías/paradas intermedias, la ruta debe
    # pasar por ellas EN ORDEN antes de llegar al destino.
    puntos = [payload.origen_id, *payload.waypoints, payload.destino_id]
    if len(puntos) > 2:
        resultado = solver.calcular_ruta_multinodo(
            puntos,
            preferencia_seguridad=payload.preferencia_seguridad,
        )
    else:
        resultado = solver.calcular_ruta(
            payload.origen_id,
            payload.destino_id,
            preferencia_seguridad=payload.preferencia_seguridad,
        )

    tiempo_respuesta_ms = round((time.perf_counter() - inicio) * 1000, 3)

    if not resultado.encontrada:
        raise HTTPException(
            status_code=404,
            detail=(
                f"No existe una ruta desde el nodo {payload.origen_id} "
                f"hasta el nodo {payload.destino_id} "
                f"(pasando por {payload.waypoints})."
                if payload.waypoints
                else f"No existe una ruta desde el nodo {payload.origen_id} "
                f"hasta el nodo {payload.destino_id}."
            ),
        )

    if payload.usuario_id is not None:
        background_tasks.add_task(
            _registrar_consulta_en_bg,
            payload.usuario_id,
            payload.origen_id,
            payload.destino_id,
            tiempo_respuesta_ms,
        )

    # Uso de la app: si el cliente envía el token de sesión, se atribuye la
    # consulta a esa cuenta. Sin token la ruta sigue siendo pública y anónima.
    cabecera = request.headers.get("authorization", "")
    if cabecera.lower().startswith("bearer "):
        try:
            cuenta = await buscar_por_token_hash(
                session, hash_token(cabecera.split(None, 1)[1].strip())
            )
            if cuenta is not None:
                await registrar_evento(
                    session,
                    cuenta_id=int(cuenta["id"]),
                    usuario=cuenta["usuario"],
                    evento="ruta",
                    detalle={
                        "origen": payload.origen_id,
                        "destino": payload.destino_id,
                        "ms": tiempo_respuesta_ms,
                    },
                    ip=request.client.host if request.client else None,
                )
        except Exception:
            logger.exception("no_se_pudo_registrar_uso_de_ruta")

    # Enriquecimiento venezolano: geometría, línea y tarifa de cada tramo usado.
    tramo_ids = [
        arista.tramo_id
        for arista in resultado.aristas_ruta
        if arista.tramo_id is not None
    ]
    detalles = await detalle_tramos(session, tramo_ids) if tramo_ids else {}
    tramos_ruta, tarifa_total = construir_tramos_ruta(
        resultado.aristas_ruta, detalles
    )

    respuesta = resultado.to_dict()
    respuesta["tiempo_respuesta_ms"] = tiempo_respuesta_ms
    respuesta["tramos_ruta"] = [TramoRutaOut(**tramo) for tramo in tramos_ruta]
    respuesta["tarifa_total_bolivares"] = tarifa_total
    abordajes = contar_abordajes(tramos_ruta)
    respuesta["abordajes"] = abordajes
    respuesta["tarifa_total_usd"] = round(abordajes * TARIFA_PASAJE_USD, 2)
    respuesta["perfil"] = "segura" if payload.preferencia_seguridad else "rapida"
    respuesta["nivel_riesgo_max"] = resultado.nivel_riesgo_max
    respuesta["advertencias"] = advertencias_seguridad(resultado.aristas_ruta)
    respuesta["waypoints"] = payload.waypoints
    return CalcularRutaResponse(**respuesta)
