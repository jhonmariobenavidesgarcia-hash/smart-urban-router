"""
tests/test_osm_pois.py

Pruebas de la ingesta ligera de POIs de OpenStreetMap. No se hace ninguna
llamada de red: se simulan las respuestas de Overpass y Nominatim.
"""

from __future__ import annotations

from typing import Any, AsyncIterator
from unittest.mock import AsyncMock

import pytest
from httpx import ASGITransport, AsyncClient

import api.osm_pois as osm_pois
import api.routers.nodos as nodos_router
from api.main import app
from database.connection import get_db


class _SesionFalsa:
    async def commit(self) -> None:
        return None


async def _get_db_falso() -> AsyncIterator[_SesionFalsa]:
    yield _SesionFalsa()


@pytest.fixture(autouse=True)
def _override_get_db():
    app.dependency_overrides[get_db] = _get_db_falso
    osm_pois.limpiar_cache()
    yield
    osm_pois.limpiar_cache()
    app.dependency_overrides.pop(get_db, None)


class _RespuestaFalsa:
    def __init__(self, datos: Any) -> None:
        self._datos = datos

    def raise_for_status(self) -> None:
        return None

    def json(self) -> Any:
        return self._datos


class _ClienteFalso:
    def __init__(self, datos: dict) -> None:
        self.post = AsyncMock(return_value=_RespuestaFalsa(datos))
        self.get = AsyncMock(return_value=_RespuestaFalsa({"elements": []}))


def test_clasificar_tags_de_osm() -> None:
    assert osm_pois._clasificar({"amenity": "school"})[:2] == ("COLEGIO", "COLEGIOS")
    assert osm_pois._clasificar({"amenity": "clinic"})[:2] == ("CLINICA", "SALUD")
    assert osm_pois._clasificar({"highway": "bus_stop"})[:2] == ("TERMINAL", "TERMINALES")
    assert osm_pois._clasificar({"railway": "station"})[:2] == ("ESTACION", "TERMINALES")


def test_fila_nominatim_rechaza_direcciones_y_clases_ajenas() -> None:
    """Regresión: Nominatim mezcló una avenida en la búsqueda de 'school'."""
    clases_colegio = {("amenity", "school"), ("amenity", "college")}

    # El caso real: sin `name`, class=highway y un display_name de dirección.
    assert not osm_pois._fila_nominatim_es_valida({
        "class": "highway", "type": "residential", "name": "",
        "display_name": "Avenido Los Postes Negros, Barrio Cañada Honda, Maracaibo",
    }, clases_colegio)

    # Con la clase correcta pero nombre de dirección, tampoco sirve.
    assert not osm_pois._fila_nominatim_es_valida({
        "class": "amenity", "type": "school",
        "name": "Calle 100 con Avenida 19B, Barrio Sabaneta",
    }, clases_colegio)

    # Un colegio real con nombre propio sí pasa.
    assert osm_pois._fila_nominatim_es_valida({
        "class": "amenity", "type": "school", "name": "Colegio Fe y Alegría",
    }, clases_colegio)


@pytest.mark.asyncio
async def test_nominatim_solo_devuelve_pois_de_la_categoria(monkeypatch) -> None:
    monkeypatch.setattr(osm_pois, "NOMINATIM_PAUSA_SEGUNDOS", 0)

    filas = [
        {
            "class": "highway", "type": "residential",
            "osm_type": "way", "osm_id": 503788891, "name": "",
            "display_name": (
                "Avenido Los Postes Negros, Barrio Cañada Honda, Maracaibo, "
                "Estado Zulia, Venezuela"
            ),
            "lat": 10.6451416, "lon": -71.640614,
        },
        {
            "class": "amenity", "type": "school",
            "osm_type": "node", "osm_id": 987654,
            "name": "Colegio Fe y Alegría",
            "lat": 10.63, "lon": -71.64,
        },
    ]
    cliente = _ClienteFalso({})
    cliente.get = AsyncMock(return_value=_RespuestaFalsa(filas))

    pois = await osm_pois._desde_nominatim(cliente)  # type: ignore[arg-type]

    assert [p["nombre"] for p in pois] == ["Colegio Fe y Alegría"]
    assert pois[0]["id"] == "osm:node/987654"
    assert pois[0]["categoria"] == "COLEGIOS"


@pytest.mark.asyncio
async def test_overpass_parsea_nodos_y_centros_de_vias() -> None:
    cliente = _ClienteFalso({
        "elements": [
            {
                "type": "node", "id": 12253821052,
                "lat": 10.626399, "lon": -71.6493196,
                "tags": {"name": "El Guayabal", "railway": "station"},
            },
            {
                "type": "way", "id": 109677987,
                "center": {"lat": 10.6344501, "lon": -71.6275825},
                "tags": {"name": "Avenida 19B", "highway": "residential"},
            },
            # Sin nombre: se descarta.
            {"type": "node", "id": 1, "lat": 10.6, "lon": -71.6, "tags": {}},
        ]
    })
    pois = await osm_pois._desde_overpass(cliente)  # type: ignore[arg-type]

    assert [p["nombre"] for p in pois] == ["El Guayabal", "Avenida 19B"]
    assert pois[0]["id"] == "osm:node/12253821052"
    assert pois[0]["categoria"] == "TERMINALES"
    assert pois[1]["lat"] == pytest.approx(10.6344501)


@pytest.mark.asyncio
async def test_cargar_pois_usa_cache_y_nunca_lanza(monkeypatch) -> None:
    consulta = AsyncMock(return_value=[{
        "id": "osm:node/1", "nombre": "Colegio Prueba", "tipo": "COLEGIO",
        "categoria": "COLEGIOS", "lat": 10.62, "lon": -71.64,
        "alias": ["Colegio Prueba"], "referencia": "OpenStreetMap",
    }])
    monkeypatch.setattr(osm_pois, "_consultar", consulta)

    assert len(await osm_pois.cargar_pois()) == 1
    assert len(await osm_pois.cargar_pois()) == 1
    consulta.assert_awaited_once()

    monkeypatch.setattr(osm_pois, "_consultar", AsyncMock(side_effect=RuntimeError("sin red")))
    osm_pois.limpiar_cache()
    assert await osm_pois.cargar_pois() == []


@pytest.mark.asyncio
async def test_endpoint_pois_osm_devuelve_lugares_basicos(monkeypatch) -> None:
    monkeypatch.setattr(nodos_router, "cargar_pois", AsyncMock(return_value=[{
        "id": "osm:node/12253821052", "nombre": "El Guayabal", "tipo": "ESTACION",
        "categoria": "TERMINALES", "lat": 10.626399, "lon": -71.6493196,
        "alias": ["El Guayabal"], "referencia": "OpenStreetMap",
    }]))

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.get("/pois-osm")

    assert respuesta.status_code == 200
    assert respuesta.json()[0]["id"] == "osm:node/12253821052"
