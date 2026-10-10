"""
tests/test_api_rutas.py

Prueba de integración del endpoint POST /calcular-ruta. No requiere una
base de datos real: se inyecta un grafo de prueba directamente en
`api.state.graph_cache`, ya que este endpoint no toca PostgreSQL salvo
por el registro opcional en background (`usuario_id`), que aquí
no se usa.

Los endpoints /actualizar-trafico y /nodo-cercano sí requieren PostgreSQL
+ PostGIS real, por lo que sus pruebas de integración van en un módulo
aparte (ver `tests/test_api_trafico_nodos.py`, pendiente para el entorno
con base de datos disponible).
"""

import pytest
from httpx import ASGITransport, AsyncClient

from api.main import app
from api.state import graph_cache
from core.models import Arista, ModoTransporte


@pytest.fixture(autouse=True)
async def _grafo_de_prueba():
    """Carga un grafo mínimo en RAM antes de cada test, sin tocar Postgres."""
    grafo = {
        1: [
            Arista(destino_id=2, peso=5.0, modo=ModoTransporte.PIE),
            Arista(destino_id=4, peso=1.0, modo=ModoTransporte.PIE),
        ],
        2: [Arista(destino_id=3, peso=2.0, modo=ModoTransporte.PIE)],
        4: [Arista(destino_id=3, peso=1.0, modo=ModoTransporte.AUTOBUS)],
        3: [],
    }
    await graph_cache.set(grafo)
    yield


@pytest.mark.asyncio
async def test_health_check() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.get("/health")

    assert respuesta.status_code == 200
    assert respuesta.json() == {"status": "ok"}


@pytest.mark.asyncio
async def test_calcular_ruta_devuelve_la_ruta_optima() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/calcular-ruta", json={"origen_id": 1, "destino_id": 3}
        )

    assert respuesta.status_code == 200
    cuerpo = respuesta.json()
    assert cuerpo["encontrada"] is True
    assert cuerpo["distancia_total_min"] == 2.0
    assert cuerpo["nodos_ruta"] == [1, 4, 3]
    assert cuerpo["modos_ruta"] == ["PIE", "AUTOBUS"]


@pytest.mark.asyncio
async def test_calcular_ruta_sin_camino_devuelve_404() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/calcular-ruta", json={"origen_id": 3, "destino_id": 999}
        )

    assert respuesta.status_code == 404


@pytest.mark.asyncio
async def test_calcular_ruta_con_waypoints_obliga_el_desvio() -> None:
    """Sin waypoint la ruta es 1->4->3; pidiendo pasar por 2 es 1->2->3."""
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/calcular-ruta",
            json={"origen_id": 1, "destino_id": 3, "waypoints": [2]},
        )

    assert respuesta.status_code == 200
    cuerpo = respuesta.json()
    assert cuerpo["nodos_ruta"] == [1, 2, 3]
    assert cuerpo["distancia_total_min"] == pytest.approx(7.0)
    assert cuerpo["waypoints"] == [2]


def _grafo_con_riesgo() -> dict:
    """1->2->3 (seguro) vs 1->4->3 (rápido, pero 4 es zona de peligro 5)."""
    return {
        1: [
            Arista(destino_id=2, peso=5.0, modo=ModoTransporte.PIE),
            Arista(
                destino_id=4,
                peso=1.0,
                modo=ModoTransporte.PIE,
                nivel_peligro_zona=5,
                factor_riesgo=10.0,
            ),
        ],
        2: [Arista(destino_id=3, peso=1.0, modo=ModoTransporte.PIE)],
        4: [Arista(destino_id=3, peso=1.0, modo=ModoTransporte.PIE)],
        3: [],
    }


@pytest.mark.asyncio
async def test_perfil_seguro_evita_zona_de_riesgo() -> None:
    await graph_cache.set(_grafo_con_riesgo())
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/calcular-ruta",
            json={"origen_id": 1, "destino_id": 3, "preferencia_seguridad": True},
        )

    assert respuesta.status_code == 200
    cuerpo = respuesta.json()
    assert cuerpo["perfil"] == "segura"
    assert cuerpo["nodos_ruta"] == [1, 2, 3]
    assert cuerpo["nivel_riesgo_max"] == 1
    assert cuerpo["advertencias"] == []


@pytest.mark.asyncio
async def test_perfil_seguro_avisa_cuando_el_riesgo_es_inevitable() -> None:
    await graph_cache.set(
        {
            1: [
                Arista(
                    destino_id=2,
                    peso=1.0,
                    modo=ModoTransporte.PIE,
                    nivel_peligro_zona=5,
                    factor_riesgo=10.0,
                    pavimentado=False,
                )
            ],
            2: [],
        }
    )
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/calcular-ruta",
            json={"origen_id": 1, "destino_id": 2, "preferencia_seguridad": True},
        )

    cuerpo = respuesta.json()
    assert cuerpo["nivel_riesgo_max"] == 5
    assert len(cuerpo["advertencias"]) == 1
    assert "Aviso de Seguridad" in cuerpo["advertencias"][0]
