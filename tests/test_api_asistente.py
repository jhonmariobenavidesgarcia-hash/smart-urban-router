"""
tests/test_api_asistente.py

Pruebas del asistente conversacional web (api/routers/asistente.py). Igual que
las pruebas de /calcular-ruta, no requieren PostgreSQL: se inyecta un grafo de
prueba en `api.state.graph_cache`. La detección de intenciones es pura y se
prueba de forma aislada.
"""

import pytest
from httpx import ASGITransport, AsyncClient

from api.main import app
from api.routers.asistente import detectar_intencion
from api.state import graph_cache
from core.models import Arista, ModoTransporte


@pytest.fixture(autouse=True)
async def _grafo_de_prueba():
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


@pytest.mark.parametrize(
    "texto,esperada",
    [
        ("Hola, buenas tardes", "saludo"),
        ("¿Cuánto cuesta el pasaje?", "tarifa"),
        ("¿Cómo se cobra el transbordo?", "transbordo"),
        ("Quiero ir por una zona segura", "seguridad"),
        ("¿A qué hora hay más tranca?", "hora_pico"),
        ("Cómo llego a La Chinita", "plan_viaje"),
        ("Quiero reportar una vía inundada", "reportar"),
        ("Puedo pedir una parada nueva", "parada"),
        ("xyzqwerty", "desconocida"),
    ],
)
def test_detectar_intencion(texto: str, esperada: str) -> None:
    assert detectar_intencion(texto) == esperada


@pytest.mark.asyncio
async def test_faq_lista_preguntas() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.get("/asistente/faq")

    assert respuesta.status_code == 200
    cuerpo = respuesta.json()
    assert len(cuerpo) > 0
    assert {"id", "pregunta", "respuesta"} <= set(cuerpo[0].keys())


@pytest.mark.asyncio
async def test_saludo_responde_con_sugerencias() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post("/asistente", json={"texto": "hola"})

    cuerpo = respuesta.json()
    assert respuesta.status_code == 200
    assert cuerpo["intencion"] == "saludo"
    assert len(cuerpo["sugerencias"]) > 0


@pytest.mark.asyncio
async def test_pregunta_tarifa_usa_la_faq() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/asistente", json={"texto": "¿cuánto cobran el pasaje?"}
        )

    cuerpo = respuesta.json()
    assert cuerpo["intencion"] == "tarifa"
    assert "pasaje" in cuerpo["respuesta"].lower()


@pytest.mark.asyncio
async def test_tarifa_y_transbordo_muestran_montos_de_la_fuente_central() -> None:
    from api.enrich import TARIFA_PASAJE_BS, TARIFA_PASAJE_USD

    usd = f"{TARIFA_PASAJE_USD:.2f}".replace(".", ",")
    usd2 = f"{TARIFA_PASAJE_USD * 2:.2f}".replace(".", ",")
    bs = f"{TARIFA_PASAJE_BS:.0f}"
    bs2 = f"{TARIFA_PASAJE_BS * 2:.0f}"

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        for texto in ("¿Cuánto cuesta el pasaje?", "¿Cómo se cobra el transbordo?"):
            respuesta = await client.post("/asistente", json={"texto": texto})
            assert respuesta.status_code == 200
            cuerpo = respuesta.json()
            texto_respuesta = cuerpo["respuesta"]
            assert "abordaje" in texto_respuesta.lower()
            assert f"US$ {usd}" in texto_respuesta
            assert f"Bs {bs}" in texto_respuesta
            assert "2 abordajes" in texto_respuesta
            assert f"US$ {usd2}" in texto_respuesta
            assert f"Bs {bs2}" in texto_respuesta
            assert "caminar" in texto_respuesta.lower()
            assert "mapa" in texto_respuesta.lower()


@pytest.mark.asyncio
async def test_ruta_sin_coordenadas_pide_origen_destino() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/asistente", json={"texto": "cómo llego a mi casa"}
        )

    cuerpo = respuesta.json()
    assert cuerpo["intencion"] == "plan_viaje"
    assert cuerpo["datos"]["necesita_ubicacion"] is True
    assert "ubicación" in cuerpo["respuesta"].lower()


@pytest.mark.asyncio
async def test_plan_viaje_reconoce_ujgh_y_pide_ubicacion() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/asistente",
            json={"texto": "como llego a la UJGH desde Sabaneta"},
        )

    cuerpo = respuesta.json()
    assert respuesta.status_code == 200
    assert cuerpo["intencion"] == "plan_viaje"
    assert cuerpo["datos"]["necesita_ubicacion"] is True
    assert cuerpo["datos"]["destino_lugar"]["id"] == "ujgh"
    assert "UJGH" in cuerpo["respuesta"] or "José Gregorio Hernández" in cuerpo["respuesta"]


@pytest.mark.asyncio
async def test_ruta_con_nodos_calcula_y_resume() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/asistente",
            json={"texto": "cómo llego", "origen_id": 1, "destino_id": 3},
        )

    cuerpo = respuesta.json()
    assert cuerpo["intencion"] == "ruta"
    assert cuerpo["datos"]["nodos_ruta"] == [1, 4, 3]
    assert cuerpo["datos"]["distancia_total_min"] == 2.0
    assert "rápida" in cuerpo["respuesta"]


@pytest.mark.asyncio
async def test_ruta_con_waypoints_fuerza_el_desvio() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/asistente",
            json={
                "texto": "cómo llego pasando por el centro",
                "origen_id": 1,
                "destino_id": 3,
                "waypoints": [2],
            },
        )

    cuerpo = respuesta.json()
    assert cuerpo["datos"]["nodos_ruta"] == [1, 2, 3]
    assert cuerpo["datos"]["distancia_total_min"] == pytest.approx(7.0)


@pytest.mark.asyncio
async def test_estado_reporta_conteos_del_grafo() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/asistente", json={"texto": "estado de la red"}
        )

    cuerpo = respuesta.json()
    assert cuerpo["intencion"] == "estado"
    assert cuerpo["datos"]["grafo"]["nodos"] == 4
    assert cuerpo["datos"]["grafo"]["tramos"] == 4
