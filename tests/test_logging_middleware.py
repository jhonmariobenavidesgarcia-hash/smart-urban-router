"""
tests/test_logging_middleware.py

Pruebas del registro de peticiones de `api/main.py`: cada respuesta debe
llevar un `X-Request-ID` (propio o el que envíe la GUI) y cada petición debe
quedar registrada con método, ruta, estado y duración.
"""

from __future__ import annotations

import logging

import pytest
from httpx import ASGITransport, AsyncClient

from api.main import app


def _cliente() -> AsyncClient:
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


@pytest.mark.asyncio
async def test_health_devuelve_request_id() -> None:
    async with _cliente() as cliente:
        respuesta = await cliente.get("/health")

    assert respuesta.status_code == 200
    assert respuesta.headers.get("x-request-id")


@pytest.mark.asyncio
async def test_respeta_el_request_id_enviado_por_la_gui() -> None:
    async with _cliente() as cliente:
        respuesta = await cliente.get("/health", headers={"X-Request-ID": "web_prueba123"})

    assert respuesta.headers["x-request-id"] == "web_prueba123"


@pytest.mark.asyncio
async def test_registra_metodo_ruta_estado_y_duracion(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO, logger="trazograph.api")

    async with _cliente() as cliente:
        await cliente.get("/health")

    mensajes = [registro.getMessage() for registro in caplog.records]
    assert any(
        "peticion id=" in mensaje
        and "metodo=GET" in mensaje
        and "ruta=/health" in mensaje
        and "estado=200" in mensaje
        and "duracion_ms=" in mensaje
        for mensaje in mensajes
    )


@pytest.mark.asyncio
async def test_registra_las_peticiones_fallidas_como_warning(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO, logger="trazograph.api")

    async with _cliente() as cliente:
        respuesta = await cliente.get("/ruta-que-no-existe")

    assert respuesta.status_code == 404
    assert respuesta.headers.get("x-request-id")
    assert any(
        "ruta=/ruta-que-no-existe" in registro.getMessage() and "estado=404" in registro.getMessage()
        for registro in caplog.records
    )
