"""
tests/test_api_trafico_nodos.py

Pruebas de integración de GET /nodo-cercano, GET /nodos-cercanos y
POST /actualizar-trafico SIN una base de datos PostGIS real: se sobreescribe
la dependencia `get_db` con una sesión falsa y se mockean las funciones de
`database.geo_queries` / `database.traffic_repository` que sí necesitan
Postgres real. Esto cubre el hueco que dejaba `test_api_rutas.py`
(ver su docstring), que delegaba estos endpoints a verificación
manual contra una instancia real.

Lo que SÍ se prueba de verdad aquí (sin mock):
  - La validación y el contrato HTTP de los routers (`api/routers/nodos.py`
    y `api/routers/trafico.py`).
  - Que `POST /actualizar-trafico` invoca correctamente `ai.dynamic_weights`
    y recarga el grafo en RAM (`api.state.graph_cache`) tras persistir.

Lo que se mockea (porque requiere Postgres/PostGIS real):
  - `database.geo_queries.nodo_mas_cercano` (consulta espacial KNN).
  - `database.traffic_repository.*` (lecturas/escrituras de `tramos` y
    `reportes_trafico`).
  - `database.connection.cargar_grafo_desde_bd` (lee la tabla `tramos`).
"""

from __future__ import annotations

from typing import AsyncIterator
from unittest.mock import ANY, AsyncMock

import pytest
from httpx import ASGITransport, AsyncClient

import api.routers.nodos as nodos_router
import api.routers.trafico as trafico_router
from api.main import app
from api.state import graph_cache
from core.models import Grafo
from database.connection import get_db
from database.orm_models import Tramo


class _SesionFalsa:
    """Doble de `AsyncSession` que no toca Postgres: solo soporta `commit()`."""

    async def commit(self) -> None:
        return None


async def _get_db_falso() -> AsyncIterator[_SesionFalsa]:
    yield _SesionFalsa()


@pytest.fixture(autouse=True)
def _override_get_db():
    """Reemplaza la dependencia de BD real por la sesión falsa en toda la app."""
    app.dependency_overrides[get_db] = _get_db_falso
    yield
    app.dependency_overrides.pop(get_db, None)


@pytest.fixture(autouse=True)
async def _grafo_vacio_en_ram():
    """`/actualizar-trafico` recarga el grafo al final; evita `RuntimeError` de caché vacía."""
    await graph_cache.set({})
    yield


# ---------------------------------------------------------------------------
# GET /nodo-cercano
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_nodo_cercano_devuelve_el_nodo_encontrado(monkeypatch) -> None:
    nodo_esperado = {
        "id": 1,
        "nombre": "Parada Calle 10",
        "tipo": "PARADA_AUTOBUS",
        "lat": 4.7112,
        "lon": -74.0058,
        "distancia_metros": 31.4,
    }
    monkeypatch.setattr(
        nodos_router, "nodo_mas_cercano", AsyncMock(return_value=nodo_esperado)
    )

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.get(
            "/nodo-cercano", params={"lat": 4.7112, "lon": -74.0058}
        )

    assert respuesta.status_code == 200
    assert respuesta.json() == nodo_esperado


@pytest.mark.asyncio
async def test_nodo_cercano_fuera_de_radio_devuelve_404(monkeypatch) -> None:
    monkeypatch.setattr(
        nodos_router, "nodo_mas_cercano", AsyncMock(return_value=None)
    )

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.get(
            "/nodo-cercano",
            params={"lat": 0.0, "lon": 0.0, "radio_metros": 100},
        )

    assert respuesta.status_code == 404


@pytest.mark.asyncio
async def test_nodo_cercano_sin_lat_lon_devuelve_422() -> None:
    """Validación de query params (FastAPI/Pydantic) sin necesidad de mocks."""
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.get("/nodo-cercano")

    assert respuesta.status_code == 422


# ---------------------------------------------------------------------------
# GET /nodos-cercanos
# ---------------------------------------------------------------------------


def _lista_cercanos() -> list[dict]:
    return [
        {
            "id": 7,
            "nombre": "Centro (Plaza Bolívar) (parada)",
            "tipo": "PARADA_AUTOBUS",
            "lat": 10.641,
            "lon": -71.6065,
            "distancia_metros": 42.5,
        },
        {
            "id": 8,
            "nombre": "Centro (Plaza Bolívar) (esquina 1)",
            "tipo": "ESQUINA",
            "lat": 10.644,
            "lon": -71.6045,
            "distancia_metros": 180.0,
        },
    ]


@pytest.mark.asyncio
async def test_nodos_cercanos_devuelve_la_lista_ordenada(monkeypatch) -> None:
    """La GUI necesita varias paradas para que el usuario elija la correcta."""
    esperados = _lista_cercanos()
    mock = AsyncMock(return_value=esperados)
    monkeypatch.setattr(nodos_router, "nodos_cercanos", mock)

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.get(
            "/nodos-cercanos",
            params={"lat": 10.641, "lon": -71.6065, "radio_metros": 800, "limite": 5},
        )

    assert respuesta.status_code == 200
    assert respuesta.json() == esperados
    mock.assert_awaited_once()
    kwargs = mock.await_args.kwargs
    assert kwargs["radio_metros"] == pytest.approx(800.0)
    assert kwargs["limite"] == 5


@pytest.mark.asyncio
async def test_nodos_cercanos_sin_resultados_devuelve_lista_vacia(monkeypatch) -> None:
    """Zona sin paradas: 200 con [] en lugar de 404, para pintar un estado vacío."""
    monkeypatch.setattr(
        nodos_router, "nodos_cercanos", AsyncMock(return_value=[])
    )

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.get(
            "/nodos-cercanos", params={"lat": 0.0, "lon": 0.0}
        )

    assert respuesta.status_code == 200
    assert respuesta.json() == []


@pytest.mark.asyncio
async def test_nodos_cercanos_valida_limite_y_radio(monkeypatch) -> None:
    """`limite` y `radio_metros` tienen cotas: evita consultas desmedidas."""
    llamada = AsyncMock(return_value=[])
    monkeypatch.setattr(nodos_router, "nodos_cercanos", llamada)

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        demasiadas = await client.get(
            "/nodos-cercanos", params={"lat": 10.0, "lon": -71.0, "limite": 999}
        )
        radio_cero = await client.get(
            "/nodos-cercanos", params={"lat": 10.0, "lon": -71.0, "radio_metros": 0}
        )

    assert demasiadas.status_code == 422
    assert radio_cero.status_code == 422
    llamada.assert_not_awaited()


# ---------------------------------------------------------------------------
# POST /actualizar-trafico
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_actualizar_trafico_tramo_inexistente_devuelve_404(monkeypatch) -> None:
    monkeypatch.setattr(
        trafico_router, "obtener_tramo", AsyncMock(return_value=None)
    )

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/actualizar-trafico",
            json={"tramo_id": 999, "nivel_congestion": 0.5, "clima": "lluvia"},
        )

    assert respuesta.status_code == 404


@pytest.mark.asyncio
async def test_actualizar_trafico_recalcula_y_recarga_el_grafo(monkeypatch) -> None:
    tramo_existente = Tramo(
        id=1,
        origen_id=1,
        destino_id=2,
        modo="PIE",
        distancia_metros=100.0,
        tiempo_base_min=3.5,
        peso_dinamico=1.0,
    )
    grafo_recargado: Grafo = {1: []}

    monkeypatch.setattr(
        trafico_router, "obtener_tramo", AsyncMock(return_value=tramo_existente)
    )
    registrar_mock = AsyncMock(return_value=None)
    actualizar_peso_mock = AsyncMock(return_value=None)
    cargar_grafo_mock = AsyncMock(return_value=grafo_recargado)
    monkeypatch.setattr(trafico_router, "registrar_reporte_trafico", registrar_mock)
    monkeypatch.setattr(
        trafico_router, "actualizar_peso_dinamico_tramo", actualizar_peso_mock
    )
    monkeypatch.setattr(trafico_router, "cargar_grafo_desde_bd", cargar_grafo_mock)

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/actualizar-trafico",
            json={"tramo_id": 1, "nivel_congestion": 0.9, "clima": "lluvia"},
        )

    assert respuesta.status_code == 200
    cuerpo = respuesta.json()
    assert cuerpo["tramo_id"] == 1
    assert cuerpo["grafo_recargado"] is True
    # factor real de ai/dynamic_weights: 1.0 + 0.9*0.5 + 0.15 (lluvia) = 1.6
    assert cuerpo["peso_dinamico_actualizado"] == pytest.approx(1.6)

    registrar_mock.assert_awaited_once()
    actualizar_peso_mock.assert_awaited_once_with(ANY, 1, pytest.approx(1.6))
    cargar_grafo_mock.assert_awaited_once()

    # El grafo cacheado en RAM debe ser exactamente el que devolvió la recarga.
    assert await graph_cache.get() == grafo_recargado
