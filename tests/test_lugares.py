"""
tests/test_lugares.py

Pruebas del catálogo de lugares cotidianos y de GET /lugares.

El catálogo (URU, Sabaneta, LUZ…) se prueba de verdad, sin base de datos. La
consulta espacial `nodos_cercanos` se mockea porque requiere PostGIS: aquí nos
interesa el contrato HTTP, el orden de las paradas y el filtrado de nodos que
el solver no puede usar (p. ej. un punto de interés).
"""

from __future__ import annotations

from typing import AsyncIterator
from unittest.mock import AsyncMock

import pytest
from httpx import ASGITransport, AsyncClient

import api.routers.nodos as nodos_router
from api.main import app
from database.connection import get_db
from database.lugares_catalogo import buscar_lugares, normalizar, obtener_lugar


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


# ---------------------------------------------------------------------------
# Catálogo
# ---------------------------------------------------------------------------


def test_normalizar_ignora_tildes_y_mayusculas() -> None:
    assert normalizar("  LA CAÑADA  ") == "la canada"
    assert normalizar("URÚ") == "uru"


@pytest.mark.parametrize(
    ("texto", "id_esperado"),
    [
        ("uru", "uru"),
        ("URU universidad", "uru"),
        ("universidad rafael urdaneta", "uru"),
        ("sabaneta", "sabaneta"),
        ("padilla", "padilla"),
        ("paseo ciencias", "paseo-ciencias"),
        ("la cañada", "la-canada"),
        ("sahum", "hospital-universitario"),
        ("hospital universitario de maracaibo", "hospital-universitario"),
        ("nucleo humanistico", "luz-nucleo-humanistico"),
        ("libertador", "centro"),
        ("avenida sabaneta", "av-sabaneta"),
        # Zona focal verificada en OSM (Sabaneta / El Guayabal / Villa Metro).
        ("calle 100", "calle-100a-villa-metro"),
        ("calle 100a", "calle-100a-villa-metro"),
        ("villa metro", "villa-metro"),
        ("conjunto residencial villa metro", "villa-metro"),
        ("guayabal", "el-guayabal"),
        ("estacion el guayabal", "el-guayabal"),
        ("avenida 19b", "av-19b"),
        ("av 20", "av-20"),
    ],
)
def test_buscar_lugares_encuentra_alias(texto: str, id_esperado: str) -> None:
    resultados = buscar_lugares(texto, limite=5)
    assert resultados, f"no se encontró nada para {texto!r}"
    assert resultados[0]["id"] == id_esperado


@pytest.mark.parametrize(
    ("id_lugar", "lat", "lon"),
    [
        ("sabaneta", 10.6300279, -71.6398429),
        ("av-sabaneta", 10.6389278, -71.6230300),
        ("calle-100a-villa-metro", 10.6265984, -71.6446277),
        ("villa-metro", 10.6256704, -71.6461609),
        ("el-guayabal", 10.6263990, -71.6493196),
        ("av-19b", 10.6344501, -71.6275825),
        ("av-20", 10.6156537, -71.6395737),
    ],
)
def test_coordenadas_focales_coinciden_con_osm(
    id_lugar: str, lat: float, lon: float
) -> None:
    """Evita que una etiqueta vuelva a apuntar a otra zona de Maracaibo."""
    lugar = obtener_lugar(id_lugar)
    assert lugar is not None
    assert lugar["lat"] == pytest.approx(lat)
    assert lugar["lon"] == pytest.approx(lon)
    assert "OSM" in lugar["referencia"]


def test_buscar_lugares_sin_texto_devuelve_destacados() -> None:
    resultados = buscar_lugares("", limite=4)
    assert len(resultados) == 4
    # URU es el destino destacado número 1 del catálogo.
    assert resultados[0]["id"] == "uru"


def test_buscar_lugares_desconocido_devuelve_lista_vacia() -> None:
    assert buscar_lugares("castillo de fuego inexistente") == []


@pytest.mark.asyncio
async def test_lugares_catalogo_filtra_por_categoria_y_alias() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        salud = await client.get("/lugares-catalogo", params={"categoria": "SALUD"})
        sahum = await client.get(
            "/lugares-catalogo", params={"categoria": "SALUD", "texto": "sahum"}
        )
        universidades = await client.get(
            "/lugares-catalogo", params={"categoria": "UNIVERSIDADES"}
        )

    assert salud.status_code == 200
    ids_salud = {item["id"] for item in salud.json()}
    assert {"hospital-universitario", "clinica-santa-maria", "clinica-la-fe"} <= ids_salud
    assert all(item["categoria"] == "SALUD" for item in salud.json())

    assert sahum.status_code == 200
    assert [item["id"] for item in sahum.json()] == ["hospital-universitario"]

    assert universidades.status_code == 200
    ids_uni = {item["id"] for item in universidades.json()}
    assert {
        "luz", "luz-nucleo-tecnico", "luz-nucleo-humanistico",
        "luz-nucleo-medicina", "ujgh", "urbe", "uru", "unica", "iutm",
    } <= ids_uni


def test_buscar_lugares_reconoce_ujgh_y_alias() -> None:
    esperado = "ujgh"
    for texto in (
        "UJGH",
        "la UJGH",
        "universidad ujgh",
        "Universidad Dr. José Gregorio Hernández",
        "universidad jose gregorio hernandez",
        "como llego a la ujgh",
    ):
        resultados = buscar_lugares(texto, limite=5)
        assert resultados, f"no se encontró nada para {texto!r}"
        assert resultados[0]["id"] == esperado


# ---------------------------------------------------------------------------
# GET /lugares
# ---------------------------------------------------------------------------


def _paradas_de_ejemplo() -> list[dict]:
    return [
        {
            "id": 1,
            "nombre": "Centro (Plaza Bolívar) (parada)",
            "tipo": "PARADA_AUTOBUS",
            "lat": 10.641,
            "lon": -71.6065,
            "distancia_metros": 620.0,
        },
        {
            "id": 2,
            "nombre": "Centro (Plaza Bolívar) (esquina 1)",
            "tipo": "ESQUINA",
            "lat": 10.644,
            "lon": -71.6045,
            "distancia_metros": 700.0,
        },
        {
            "id": 99,
            "nombre": "Punto de interés sin aristas",
            "tipo": "PUNTO_INTERES",
            "lat": 10.649,
            "lon": -71.596,
            "distancia_metros": 5.0,
        },
    ]


@pytest.mark.asyncio
async def test_lugares_devuelve_parada_sugerida_y_descarta_no_rutables(
    monkeypatch,
) -> None:
    mock = AsyncMock(return_value=_paradas_de_ejemplo())
    monkeypatch.setattr(nodos_router, "nodos_cercanos", mock)

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.get(
            "/lugares",
            params={
                "texto": "URU",
                "lat": 10.641,
                "lon": -71.6065,
                "limite": 1,
            },
        )

    assert respuesta.status_code == 200
    cuerpo = respuesta.json()
    assert len(cuerpo) == 1
    lugar = cuerpo[0]
    assert lugar["id"] == "uru"
    assert lugar["nombre"].startswith("Universidad Rafael Urdaneta")
    assert lugar["distancia_metros"] > 0
    # El punto de interés se descarta: el solver no lo puede usar.
    assert [p["id"] for p in lugar["paradas"]] == [1, 2]
    assert lugar["paradas"][0]["id"] == 1
    assert mock.await_args.kwargs["radio_metros"] == pytest.approx(4000.0)


@pytest.mark.asyncio
async def test_lugares_sin_texto_devuelve_destacados(monkeypatch) -> None:
    monkeypatch.setattr(
        nodos_router, "nodos_cercanos", AsyncMock(return_value=_paradas_de_ejemplo())
    )

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.get("/lugares", params={"limite": 3})

    assert respuesta.status_code == 200
    cuerpo = respuesta.json()
    assert len(cuerpo) == 3
    assert cuerpo[0]["id"] == "uru"
    # Sin lat/lon no se inventa una distancia desde el usuario.
    assert cuerpo[0]["distancia_metros"] is None


@pytest.mark.asyncio
async def test_lugares_desconocido_devuelve_lista_vacia(monkeypatch) -> None:
    llamada = AsyncMock()
    monkeypatch.setattr(nodos_router, "nodos_cercanos", llamada)

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.get(
            "/lugares", params={"texto": "castillo de fuego inexistente"}
        )

    assert respuesta.status_code == 200
    assert respuesta.json() == []
    llamada.assert_not_awaited()


@pytest.mark.asyncio
async def test_lugares_valida_limite_y_texto() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        demasiados = await client.get("/lugares", params={"limite": 99})
        texto_largo = await client.get("/lugares", params={"texto": "x" * 200})

    assert demasiados.status_code == 422
    assert texto_largo.status_code == 422
