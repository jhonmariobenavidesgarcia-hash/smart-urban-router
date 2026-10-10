"""
tests/test_api_catastro_ia.py

Pruebas de los endpoints nuevos del catastro (nod/lineas/tramos/paradas
flexibles) y de la IA nativa (GET /estado-red, POST /estimar-tiempo), sin
Postgres real: se sobreescribe `get_db` con una sesión falsa y se mockea el
repositorio (`database.catastro_repository`).
"""

from __future__ import annotations

from typing import AsyncIterator
from unittest.mock import AsyncMock

import pytest
from httpx import ASGITransport, AsyncClient

import api.routers.catastro as catastro_router
import api.routers.ia as ia_router
from api.main import app
from api.state import graph_cache
from core.models import Arista, Grafo, ModoTransporte
from database.connection import get_db


class _SesionFalsa:
    async def commit(self) -> None:
        return None


async def _get_db_falso() -> AsyncIterator[_SesionFalsa]:
    yield _SesionFalsa()


@pytest.fixture(autouse=True)
def _override_get_db():
    app.dependency_overrides[get_db] = _get_db_falso
    yield
    app.dependency_overrides.pop(get_db, None)


@pytest.fixture(autouse=True)
async def _grafo_en_ram():
    await graph_cache.set(
        {
            1: [Arista(destino_id=2, peso=5.0, modo=ModoTransporte.AUTOBUS, tramo_id=10)],
            2: [],
        }
    )
    yield


# ---------------------------------------------------------------------------
# GET /nodos, /lineas, /tramos, /paradas-flexibles
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_listar_nodos(monkeypatch) -> None:
    nodos = [
        {"id": 1, "nombre": "Plaza Bolívar", "tipo": "PARADA_AUTOBUS", "lat": 10.64, "lon": -71.6}
    ]
    monkeypatch.setattr(catastro_router, "listar_nodos", AsyncMock(return_value=nodos))
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.get("/nodos")
    assert respuesta.status_code == 200
    assert respuesta.json() == nodos


@pytest.mark.asyncio
async def test_listar_lineas(monkeypatch) -> None:
    lineas = [{"id": 1, "nombre": "MAÑONGO", "tipo": "BUS_POR_PUESTO", "tarifa_bolivares": 0.6}]
    monkeypatch.setattr(catastro_router, "listar_lineas", AsyncMock(return_value=lineas))
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.get("/lineas")
    assert respuesta.status_code == 200
    assert respuesta.json() == [
        {"id": 1, "nombre": "MAÑONGO", "tipo": "BUS_POR_PUESTO", "tarifa_bolivares": 0.6}
    ]


@pytest.mark.asyncio
async def test_listar_tramos(monkeypatch) -> None:
    tramos = [
        {
            "id": 1,
            "origen_id": 1,
            "destino_id": 2,
            "modo": "PIE",
            "distancia_metros": 100.0,
            "tiempo_base_min": 3.0,
            "peso_dinamico": 1.0,
            "linea_id": None,
            "linea_nombre": None,
            "coords": [[10.64, -71.6], [10.64, -71.61]],
        }
    ]
    monkeypatch.setattr(catastro_router, "listar_tramos", AsyncMock(return_value=tramos))
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.get("/tramos")
    assert respuesta.status_code == 200
    assert respuesta.json()[0]["coords"][0] == [10.64, -71.6]


@pytest.mark.asyncio
async def test_listar_paradas_flexibles(monkeypatch) -> None:
    flexibles = [{"id": 1, "nombre": "Av. El Milagro", "lat": 10.622, "lon": -71.601, "reportado_por": "gui"}]
    monkeypatch.setattr(
        catastro_router, "listar_nodos_flexibles", AsyncMock(return_value=flexibles)
    )
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.get("/paradas-flexibles")
    assert respuesta.status_code == 200
    assert respuesta.json() == flexibles


@pytest.mark.asyncio
async def test_crear_nodo_flexible(monkeypatch) -> None:
    creado = {"id": 7, "nombre": "Parada a la voz", "lat": 10.5, "lon": -71.6}
    monkeypatch.setattr(
        catastro_router,
        "registrar_nodo_flexible",
        AsyncMock(return_value=creado),
    )
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/nodo-flexible",
            json={"nombre": "Parada a la voz", "lat": 10.5, "lon": -71.6, "reportado_por": "gui"},
        )
    assert respuesta.status_code == 201
    assert respuesta.json() == {"id": 7, "nombre": "Parada a la voz", "lat": 10.5, "lon": -71.6}


@pytest.mark.asyncio
async def test_crear_nodo_flexible_valida_lat_lon() -> None:
    """Pydantic rechaza coordenadas fuera de rango antes de tocar BD."""
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/nodo-flexible",
            json={"nombre": "Parada inválida", "lat": 95.0, "lon": -71.6},
        )
    assert respuesta.status_code == 422


# ---------------------------------------------------------------------------
# IA nativa
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_estado_red(monkeypatch) -> None:
    conteos = {
        "nodos": 10,
        "tramos": 26,
        "lineas": 4,
        "paradas_flexibles": 1,
        "zonas_precaucion": 2,
    }
    monkeypatch.setattr(ia_router, "contar_red", AsyncMock(return_value=conteos))
    monkeypatch.setattr(
        ia_router, "contar_reportes_activos", AsyncMock(return_value=3)
    )
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.get("/estado-red")
    assert respuesta.status_code == 200
    cuerpo = respuesta.json()
    assert cuerpo["grafo"]["nodos"] == 10
    assert cuerpo["grafo"]["reportes_activos"] == 3
    assert cuerpo["grafo"]["zonas_precaucion"] == 2
    assert 0.5 <= cuerpo["factor_eta_sugerido"] <= 5.0
    assert "hora_pico" in cuerpo["ahora"]


@pytest.mark.asyncio
async def test_estimar_tiempo_con_hora_pico() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/estimar-tiempo",
            json={"origen_id": 1, "destino_id": 2, "hora": 17, "dia_semana": 1},
        )
    assert respuesta.status_code == 200
    cuerpo = respuesta.json()
    assert cuerpo["encontrada"] is True
    assert cuerpo["tiempo_base_min"] == pytest.approx(5.0)
    # 1.0 base (sin congestión ni clima) * 1.40 (pico de salida) = 7.0
    assert cuerpo["factor_estimado"] == pytest.approx(1.40)
    assert cuerpo["eta_estimada_min"] == pytest.approx(7.0)


@pytest.mark.asyncio
async def test_estimar_tiempo_ruta_inexistente_404() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/estimar-tiempo",
            json={"origen_id": 2, "destino_id": 1, "hora": 8, "dia_semana": 0},
        )
    assert respuesta.status_code == 404