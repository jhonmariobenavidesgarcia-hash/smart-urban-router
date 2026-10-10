"""
database/traffic_repository.py

Responsabilidad ÚNICA: escrituras relacionadas con tráfico —
insertar en `reportes_trafico` y actualizar `tramos.peso_dinamico`.
No calcula el factor (eso es responsabilidad de `ai.dynamic_weights`),
solo persiste el resultado.
"""

from __future__ import annotations

import datetime as dt
from typing import Optional

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from database.orm_models import ReporteTrafico, Tramo


async def existe_tramo(session: AsyncSession, tramo_id: int) -> bool:
    """Verifica que un tramo exista antes de reportar tráfico sobre él."""
    tramo = await session.get(Tramo, tramo_id)
    return tramo is not None


async def registrar_reporte_trafico(
    session: AsyncSession,
    tramo_id: int,
    nivel_congestion: float,
    clima: str,
    factor_velocidad: float,
) -> ReporteTrafico:
    """Inserta un nuevo registro histórico en `reportes_trafico`."""
    reporte = ReporteTrafico(
        tramo_id=tramo_id,
        fecha_hora=dt.datetime.utcnow(),
        nivel_congestion=nivel_congestion,
        clima=clima,
        factor_velocidad=factor_velocidad,
    )
    session.add(reporte)
    await session.flush()
    return reporte


async def actualizar_peso_dinamico_tramo(
    session: AsyncSession,
    tramo_id: int,
    nuevo_peso_dinamico: float,
) -> None:
    """Actualiza `tramos.peso_dinamico` para que el próximo cálculo de ruta lo use."""
    await session.execute(
        update(Tramo)
        .where(Tramo.id == tramo_id)
        .values(peso_dinamico=nuevo_peso_dinamico)
    )


async def obtener_tramo(session: AsyncSession, tramo_id: int) -> Optional[Tramo]:
    """Obtiene un tramo por id, o None si no existe."""
    return await session.get(Tramo, tramo_id)
