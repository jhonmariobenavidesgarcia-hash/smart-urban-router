"""
tests/test_social_integridad.py

Regresiones de los arreglos sin migraciones:
  * un votante identificado no puede contar dos veces;
  * los pesos de reportes caducados vuelven a su valor base;
  * el router propaga la identidad opcional del votante.
"""

from __future__ import annotations

from dataclasses import dataclass
from unittest.mock import AsyncMock

import pytest
from httpx import ASGITransport, AsyncClient

import api.routers.social as social_router
import database.social_repository as social_repo
from api.main import app
from database.connection import get_db


@dataclass
class _Fila:
    id: int
    peso_dinamico: float = 1.0


class _Resultado:
    def __init__(self, filas) -> None:
        self._filas = filas

    def all(self):
        return self._filas


class _SesionFalsa:
    """Sesión mínima que solo registra las sentencias que recibe."""

    def __init__(self, respuestas: list[list]) -> None:
        self.respuestas = list(respuestas)
        self.sentencias = []

    async def execute(self, sentencia):
        self.sentencias.append(sentencia)
        return _Resultado(self.respuestas.pop(0) if self.respuestas else [])

    async def commit(self) -> None:
        return None


@pytest.fixture(autouse=True)
def _limpiar_memoria() -> None:
    social_repo._votos_registrados.clear()
    yield
    social_repo._votos_registrados.clear()


def test_voto_duplicado_no_cuenta_dos_veces() -> None:
    assert social_repo._ya_registro("confirmar", 7, 42) is False
    assert social_repo._ya_registro("confirmar", 7, 42) is True
    # Otro votante u objetivo distinto sí cuenta.
    assert social_repo._ya_registro("confirmar", 7, 43) is False
    assert social_repo._ya_registro("confirmar", 8, 42) is False
    # Sin identidad no se puede deduplicar (no hay con qué distinguir personas).
    assert social_repo._ya_registro("confirmar", 7, None) is False
    assert social_repo._ya_registro("confirmar", 7, None) is False


@pytest.mark.asyncio
async def test_revertir_pesos_expirados_recupera_valor_base() -> None:
    # 1) tramos elevados; 2) historial de tráfico; 3..6) reportes vigentes
    # por tipo (ninguno); el resto son los UPDATE correctores.
    sesion = _SesionFalsa(
        [
            [_Fila(1, 2.5), _Fila(2, 3.0), _Fila(3, 1.2)],
            [(1, 1.0), (3, 1.2)],
            [],
            [],
            [],
            [],
        ]
    )
    corregidos = await social_repo.revertir_pesos_expirados(sesion)

    assert corregidos == 2
    updates = [s for s in sesion.sentencias if "UPDATE tramos SET peso_dinamico" in str(s)]
    assert len(updates) == 2


@pytest.mark.asyncio
async def test_confirmar_reporte_propaga_votante(monkeypatch) -> None:
    confirmar = AsyncMock(
        return_value={
            "id": 5,
            "confiabilidad_score": 1.0,
            "votos_positivos": 1,
            "votos_negativos": 0,
            "duplicado": False,
        }
    )
    monkeypatch.setattr(social_router, "confirmar_reporte", confirmar)
    app.dependency_overrides[get_db] = lambda: None
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as cliente:
            respuesta = await cliente.post(
                "/confirmar-reporte",
                json={"reporte_id": 5, "es_valido": True, "usuario_id": 42},
            )
    finally:
        app.dependency_overrides.pop(get_db, None)

    assert respuesta.status_code == 200
    assert confirmar.await_args.kwargs["votante_id"] == 42
    assert respuesta.json()["duplicado"] is False


@pytest.mark.asyncio
async def test_apoyar_solicitud_propaga_votante(monkeypatch) -> None:
    apoyar = AsyncMock(
        return_value={"id": 1, "apoyos": 4, "estado": "PENDIENTE", "duplicado": False}
    )
    monkeypatch.setattr(social_router, "apoyar_solicitud", apoyar)
    app.dependency_overrides[get_db] = lambda: _SesionFalsa([])
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as cliente:
            respuesta = await cliente.post("/solicitud-parada/1/apoyar?usuario_id=42")
    finally:
        app.dependency_overrides.pop(get_db, None)

    assert respuesta.status_code == 200
    assert apoyar.await_args.kwargs["votante_id"] == 42
