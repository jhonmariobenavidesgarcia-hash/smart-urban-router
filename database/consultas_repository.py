"""
database/consultas_repository.py

Responsabilidad ÚNICA: registrar en `historial_consultas` cada búsqueda
de ruta hecha por un usuario (Telegram u otro cliente). Se usa de forma
asíncrona/en background para no afectar el tiempo de respuesta de
`/calcular-ruta`.
"""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from database.orm_models import HistorialConsulta


async def registrar_consulta(
    session: AsyncSession,
    usuario_id: int,
    origen_nodo_id: int,
    destino_nodo_id: int,
    tiempo_respuesta_ms: float,
) -> None:
    """Inserta un registro de auditoría/analítica de una consulta de ruta."""
    consulta = HistorialConsulta(
        usuario_id=usuario_id,
        origen_nodo_id=origen_nodo_id,
        destino_nodo_id=destino_nodo_id,
        tiempo_respuesta_ms=tiempo_respuesta_ms,
    )
    session.add(consulta)
    await session.commit()
