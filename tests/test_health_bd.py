"""
tests/test_health_bd.py

`/health` debe dejar de mentir: con el lifespan ya arrancado, una caída de
PostgreSQL se traduce en 503. En los tests con ASGITransport (sin lifespan)
se conserva el contrato histórico {"status": "ok"}.
"""

from __future__ import annotations

from unittest.mock import AsyncMock

import pytest
from httpx import ASGITransport, AsyncClient

import api.main as main_module


def _cliente() -> AsyncClient:
    return AsyncClient(transport=ASGITransport(app=main_module.app), base_url="http://test")


@pytest.mark.asyncio
async def test_health_sin_lifespan_mantiene_respuesta_historica(monkeypatch) -> None:
    comprobacion = AsyncMock(return_value=True)
    monkeypatch.setattr(main_module, "_startup_ok", False)
    monkeypatch.setattr(main_module, "verificar_base_de_datos", comprobacion)
    async with _cliente() as cliente:
        respuesta = await cliente.get("/health")
    comprobacion.assert_not_awaited()
    assert respuesta.status_code == 200
    assert respuesta.json() == {"status": "ok"}


@pytest.mark.asyncio
async def test_health_con_bd_disponible_devuelve_ok(monkeypatch) -> None:
    monkeypatch.setattr(main_module, "_startup_ok", True)
    monkeypatch.setattr(
        main_module, "verificar_base_de_datos", AsyncMock(return_value=True)
    )
    async with _cliente() as cliente:
        respuesta = await cliente.get("/health")
    assert respuesta.status_code == 200
    assert respuesta.json() == {"status": "ok"}


@pytest.mark.asyncio
async def test_health_con_bd_caida_devuelve_503(monkeypatch) -> None:
    monkeypatch.setattr(main_module, "_startup_ok", True)
    monkeypatch.setattr(
        main_module,
        "verificar_base_de_datos",
        AsyncMock(side_effect=ConnectionError("BD no disponible")),
    )
    async with _cliente() as cliente:
        respuesta = await cliente.get("/health")
    assert respuesta.status_code == 503
    assert respuesta.json()["status"] == "error"
    assert "Base de datos" in respuesta.json()["detail"]
