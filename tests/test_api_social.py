"""
tests/test_api_social.py

Pruebas de la capa participativa (api/routers/social.py) sin Postgres real:
se sobreescribe `get_db` con una sesión falsa y se mockean las funciones de
`database.social_repository`. La recarga del grafo también se mockea.
"""

from __future__ import annotations

from typing import AsyncIterator
from unittest.mock import AsyncMock

import pytest
from httpx import ASGITransport, AsyncClient

import api.routers.social as social_router
from api.main import app
from api.state import graph_cache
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


@pytest.mark.asyncio
async def test_zonas_precaucion(monkeypatch) -> None:
    zonas = [
        {
            "id": 1,
            "nombre": "La Cañada - tramo oscuro",
            "tipo_riesgo": "ILUMINACION_NULA",
            "nivel_peligro": 5,
            "geojson": "{}",
        }
    ]
    monkeypatch.setattr(social_router, "listar_zonas_precaucion", AsyncMock(return_value=zonas))
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.get("/zonas-precaucion")
    assert respuesta.status_code == 200
    assert respuesta.json()[0]["nivel_peligro"] == 5


@pytest.mark.asyncio
async def test_reportar_evento_afecta_el_grafo(monkeypatch) -> None:
    usuario = type("U", (), {"id": 99})()
    monkeypatch.setattr(
        social_router, "obtener_o_crear_usuario", AsyncMock(return_value=usuario)
    )
    monkeypatch.setattr(
        social_router,
        "crear_reporte",
        AsyncMock(
            return_value={
                "id": 7,
                "tipo_alerta": "PALO_DE_AGUA",
                "lat": 10.64,
                "lon": -71.60,
                "descripcion": "Calle inundada",
                "confiabilidad_score": 0.0,
                "tiempo_vida_min": 45,
                "expira_en": "2026-01-01T00:00:00+00:00",
            }
        ),
    )
    monkeypatch.setattr(
        social_router, "aplicar_reporte_a_tramos", AsyncMock(return_value=4)
    )
    reversion = AsyncMock(return_value=0)
    monkeypatch.setattr(social_router, "revertir_pesos_expirados", reversion)
    recarga = AsyncMock(return_value={1: []})
    monkeypatch.setattr(social_router, "cargar_grafo_desde_bd", recarga)
    set_grafo = AsyncMock()
    monkeypatch.setattr(graph_cache, "set", set_grafo)

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/reportar-evento",
            json={
                "tipo_alerta": "PALO_DE_AGUA",
                "lat": 10.64,
                "lon": -71.60,
                "descripcion": "Calle inundada",
                "usuario_id": 123,
            },
        )

    assert respuesta.status_code == 201
    cuerpo = respuesta.json()
    assert cuerpo["tramos_afectados"] == 4
    assert cuerpo["grafo_recargado"] is True
    reversion.assert_awaited_once()
    recarga.assert_awaited_once()
    set_grafo.assert_awaited_once()


@pytest.mark.asyncio
async def test_reportar_evento_tipo_invalido_400() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/reportar-evento",
            json={"tipo_alerta": "NO_EXISTE", "lat": 10.64, "lon": -71.60},
        )
    assert respuesta.status_code == 400


@pytest.mark.asyncio
async def test_feed_cerca(monkeypatch) -> None:
    filas = [
        {
            "id": 1,
            "usuario_id": 9,
            "tipo_alerta": "TRANCA",
            "descripcion": "Tranca en C1",
            "confiabilidad_score": 1.0,
            "votos_positivos": 1,
            "votos_negativos": 0,
            "expira_en": "2026-01-01T01:00:00+00:00",
            "lat": 10.64,
            "lon": -71.60,
            "distancia_metros": 120.5,
        }
    ]
    monkeypatch.setattr(social_router, "feed_cerca", AsyncMock(return_value=filas))
    monkeypatch.setattr(
        social_router, "revertir_pesos_expirados", AsyncMock(return_value=0)
    )
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.get("/feed-cerca?lat=10.64&lon=-71.60&radio_km=3")
    assert respuesta.status_code == 200
    assert respuesta.json()[0]["tipo_alerta"] == "TRANCA"


@pytest.mark.asyncio
async def test_confirmar_reporte(monkeypatch) -> None:
    monkeypatch.setattr(
        social_router,
        "confirmar_reporte",
        AsyncMock(
            return_value={
                "id": 5,
                "confiabilidad_score": 1.0,
                "votos_positivos": 1,
                "votos_negativos": 0,
            }
        ),
    )
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/confirmar-reporte", json={"reporte_id": 5, "es_valido": True}
        )
    assert respuesta.status_code == 200
    assert respuesta.json()["confiabilidad_score"] == 1.0


@pytest.mark.asyncio
async def test_perfil_reportero(monkeypatch) -> None:
    monkeypatch.setattr(
        social_router,
        "perfil_usuario",
        AsyncMock(
            return_value={
                "usuario_id": 123,
                "alias": "Vecino",
                "reportes_totales": 5,
                "reportes_confirmados": 4,
                "reputacion": 0.8,
                "etiqueta": "Reportero Confiable",
            }
        ),
    )
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.get("/perfil/123")
    assert respuesta.status_code == 200
    assert respuesta.json()["etiqueta"] == "Reportero Confiable"


# ---------------------------------------------------------------------------
# Solicitudes de parada / línea
# ---------------------------------------------------------------------------


def _solicitud_falsa(**cambios) -> dict:
    base = {
        "id": 1,
        "texto": "Necesito una parada en Av. Circunvalación 3",
        "linea_deseada": "La Coromoto",
        "referencia": "Av. Circunvalación 3",
        "lat": 10.64,
        "lon": -71.60,
        "radio_metros": 400.0,
        "estado": "PENDIENTE",
        "alias": "Vecino TrazoGraph",
        "apoyos": 0,
        "creado_en": "2026-01-01T00:00:00+00:00",
    }
    base.update(cambios)
    return base


@pytest.mark.asyncio
async def test_solicitar_parada(monkeypatch) -> None:
    crear = AsyncMock(return_value=_solicitud_falsa())
    monkeypatch.setattr(social_router, "crear_solicitud_parada", crear)

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/solicitar-parada",
            json={
                "texto": "Necesito una parada en Av. Circunvalación 3",
                "linea_deseada": "La Coromoto",
                "referencia": "Av. Circunvalación 3",
                "lat": 10.64,
                "lon": -71.60,
                "usuario_id": 777,
            },
        )

    assert respuesta.status_code == 201
    assert respuesta.json()["estado"] == "PENDIENTE"
    assert crear.await_args.kwargs["linea_deseada"] == "La Coromoto"


@pytest.mark.asyncio
async def test_solicitar_parada_texto_corto_422() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post("/solicitar-parada", json={"texto": "hola"})
    assert respuesta.status_code == 422


@pytest.mark.asyncio
async def test_listar_solicitudes_parada(monkeypatch) -> None:
    monkeypatch.setattr(
        social_router,
        "listar_solicitudes_parada",
        AsyncMock(return_value=[_solicitud_falsa(id=2, apoyos=3)]),
    )
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.get("/solicitudes-parada?estado=PENDIENTE")
    assert respuesta.status_code == 200
    assert respuesta.json()[0]["apoyos"] == 3


@pytest.mark.asyncio
async def test_apoyar_solicitud(monkeypatch) -> None:
    monkeypatch.setattr(
        social_router,
        "apoyar_solicitud",
        AsyncMock(return_value={"id": 1, "apoyos": 4, "estado": "PENDIENTE"}),
    )
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post("/solicitud-parada/1/apoyar")
    assert respuesta.status_code == 200
    assert respuesta.json()["apoyos"] == 4


@pytest.mark.asyncio
async def test_apoyar_solicitud_inexistente_404(monkeypatch) -> None:
    monkeypatch.setattr(social_router, "apoyar_solicitud", AsyncMock(return_value=None))
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post("/solicitud-parada/999/apoyar")
    assert respuesta.status_code == 404


# ---------------------------------------------------------------------------
# Mapa de calor y nacimiento de paradas/rutas
# ---------------------------------------------------------------------------


def _foco_falso(**cambios) -> dict:
    base = {
        "lat": 10.6254,
        "lon": -71.6124,
        "peso": 4.0,
        "total_solicitudes": 3,
        "apoyos": 3,
        "ids": [1, 2, 3],
        "nivel": 0.66,
        "radio_metros": 245.0,
        "puede_nacer": False,
        "solicitud_nacible_id": None,
        "en_zona_riesgo": True,
        "zona_riesgo": {
            "id": 2,
            "nombre": "Calle sin pavimento - Zona Industrial (El Milagro)",
            "tipo_riesgo": "CALLE_SIN_PAVIMENTO",
            "nivel_peligro": 4,
            "distancia_metros": 12.5,
        },
    }
    base.update(cambios)
    return base


@pytest.mark.asyncio
async def test_mapa_calor_paradas(monkeypatch) -> None:
    monkeypatch.setattr(
        social_router,
        "mapa_calor_paradas",
        AsyncMock(
            return_value={
                "focos": [_foco_falso()],
                "total_solicitudes": 3,
                "umbral_apoyos": 5,
                "umbral_dias": 14,
                "radio_agrupacion_metros": 300.0,
            }
        ),
    )
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.get("/mapa-calor-paradas")

    assert respuesta.status_code == 200
    cuerpo = respuesta.json()
    assert cuerpo["total_solicitudes"] == 3
    assert cuerpo["focos"][0]["zona_riesgo"]["nivel_peligro"] == 4


@pytest.mark.asyncio
async def test_nacer_solicitud(monkeypatch) -> None:
    monkeypatch.setattr(
        social_router,
        "nacer_solicitud",
        AsyncMock(
            return_value={
                **_solicitud_falsa(apoyos=5, estado="APROBADA"),
                "nacida": True,
                "motivo": "APOYOS",
                "tipo_nacimiento": "PARADA",
                "nombre": "Parada ciudadana · Av. Circunvalación 3",
                "nodo_flexible_id": 12,
                "puede_nacer": True,
                "apoyos_objetivo": 5,
                "apoyos_faltantes": 0,
                "dias_objetivo": 14,
                "dias_transcurridos": 2,
                "dias_faltantes": 12,
            }
        ),
    )
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post("/solicitud-parada/1/nacer")

    assert respuesta.status_code == 200
    cuerpo = respuesta.json()
    assert cuerpo["nacida"] is True
    assert cuerpo["tipo_nacimiento"] == "PARADA"
    assert cuerpo["nodo_flexible_id"] == 12


@pytest.mark.asyncio
async def test_nacer_solicitud_inexistente_404(monkeypatch) -> None:
    monkeypatch.setattr(social_router, "nacer_solicitud", AsyncMock(return_value=None))
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post("/solicitud-parada/999/nacer")
    assert respuesta.status_code == 404


@pytest.mark.asyncio
async def test_procesar_nacimientos(monkeypatch) -> None:
    monkeypatch.setattr(
        social_router,
        "procesar_nacimientos",
        AsyncMock(
            return_value={
                "evaluadas": 4,
                "nacidas": [
                    {
                        **_solicitud_falsa(apoyos=5, estado="APROBADA"),
                        "nacida": True,
                        "motivo": "APOYOS",
                        "tipo_nacimiento": "PARADA",
                        "nombre": "Parada ciudadana · Av. Circunvalación 3",
                        "nodo_flexible_id": 12,
                    }
                ],
                "umbral_apoyos": 5,
                "umbral_dias": 14,
            }
        ),
    )
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post("/solicitudes-parada/procesar-nacimientos")

    assert respuesta.status_code == 200
    cuerpo = respuesta.json()
    assert cuerpo["evaluadas"] == 4
    assert len(cuerpo["nacidas"]) == 1
    assert cuerpo["nacidas"][0]["nacida"] is True
