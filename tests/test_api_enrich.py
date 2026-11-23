"""
tests/test_api_enrich.py

Pruebas del enriquecimiento de rutas (`api/enrich.py`): cómo se arma la
lista de tramos con geometría/línea/tarifa y cómo se calcula la tarifa total
en bolívares (los tramos a pie no cobran; cada salto de bus paga de nuevo).
100% puro: sin BD, sin HTTP.
"""

from __future__ import annotations

import pytest

from api.enrich import (
    TARIFA_PASAJE_BS,
    TARIFA_PASAJE_USD,
    construir_tramos_ruta,
    contar_abordajes,
    resumir_camino_en_humano,
)
from core.models import Arista, ModoTransporte


def _detalles_base() -> dict[int, dict]:
    return {
        1: {
            "id": 1,
            "origen_id": 1,
            "destino_id": 2,
            "modo": "PIE",
            "linea_id": None,
            "linea_nombre": None,
            "tarifa_bolivares": None,
            "distancia_metros": 450.0,
            "tiempo_base_min": 5.4,
            "coords": [[10.64, -71.60], [10.64, -71.61]],
        },
        2: {
            "id": 2,
            "origen_id": 2,
            "destino_id": 5,
            "modo": "AUTOBUS",
            "linea_id": 1,
            "linea_nombre": "MAÑONGO",
            "tarifa_bolivares": 0.6,
            "distancia_metros": 1200.0,
            "tiempo_base_min": 8.0,
            "coords": [[10.64, -71.61], [10.70, -71.62]],
        },
        3: {
            "id": 3,
            "modo": "AUTOBUS",
            "linea_id": 2,
            "linea_nombre": "LA COROMOTO",
            "tarifa_bolivares": 0.6,
            "coords": [[10.70, -71.62], [10.68, -71.68]],
        },
        4: {
            "id": 4,
            "modo": "PIE",
            "linea_id": None,
            "linea_nombre": None,
            "tarifa_bolivares": None,
            "coords": [[10.68, -71.68], [10.68, -71.67]],
        },
    }


def _arista(tramo_id: int, modo: ModoTransporte) -> Arista:
    return Arista(
        destino_id=tramo_id, peso=5.0, modo=modo, tramo_id=tramo_id
    )


def test_ruta_a_pie_no_cobra_tarifa() -> None:
    tramos, tarifa = construir_tramos_ruta(
        [_arista(1, ModoTransporte.PIE)],
        _detalles_base(),
    )
    assert tarifa == 0.0
    assert tramos[0]["modo"] == "PIE"
    assert tramos[0]["linea_nombre"] is None


def test_transbordo_paga_de_nuevo() -> None:
    """PIE + bus + bus + PIE -> 2 líneas = 2 tarifas (realidad venezolana)."""
    tramos, tarifa = construir_tramos_ruta(
        [
            _arista(1, ModoTransporte.PIE),
            _arista(2, ModoTransporte.AUTOBUS),
            _arista(3, ModoTransporte.AUTOBUS),
            _arista(4, ModoTransporte.PIE),
        ],
        _detalles_base(),
    )
    assert tarifa == pytest.approx(2 * TARIFA_PASAJE_BS)  # 2 abordajes × Bs 200
    assert [t["linea_nombre"] for t in tramos if t["modo"] == "AUTOBUS"] == [
        "MAÑONGO",
        "LA COROMOTO",
    ]


def test_arista_sin_tramo_id_se_omite() -> None:
    sin_id = Arista(destino_id=2, peso=5.0, modo=ModoTransporte.PIE, tramo_id=None)
    tramos, tarifa = construir_tramos_ruta([sin_id], _detalles_base())
    assert tramos == []
    assert tarifa == 0.0


def test_misma_linea_continua_cobra_una_sola_vez() -> None:
    """Dos tramos seguidos de la MISMA línea = un solo pasaje."""
    detalles = _detalles_base()
    detalles[5] = {
        "id": 5,
        "modo": "AUTOBUS",
        "linea_id": 1,
        "linea_nombre": "MAÑONGO",
        "tarifa_bolivares": 0.6,
        "coords": [[10.70, -71.62], [10.72, -71.62]],
    }
    _, tarifa = construir_tramos_ruta(
        [_arista(2, ModoTransporte.AUTOBUS), _arista(5, ModoTransporte.AUTOBUS)],
        detalles,
    )
    assert tarifa == pytest.approx(TARIFA_PASAJE_BS)


def test_bajarse_y_volver_a_subir_misma_linea_cobra_de_nuevo() -> None:
    """Bus -> a pie -> el mismo bus otra vez: son dos abordajes."""
    detalles = _detalles_base()
    detalles[5] = {
        "id": 5,
        "modo": "AUTOBUS",
        "linea_id": 1,
        "linea_nombre": "MAÑONGO",
        "tarifa_bolivares": 0.6,
        "coords": [[10.70, -71.62], [10.72, -71.62]],
    }
    _, tarifa = construir_tramos_ruta(
        [
            _arista(2, ModoTransporte.AUTOBUS),
            _arista(1, ModoTransporte.PIE),
            _arista(5, ModoTransporte.AUTOBUS),
        ],
        detalles,
    )
    assert tarifa == pytest.approx(2 * TARIFA_PASAJE_BS)


def test_detalle_faltante_no_rompe() -> None:
    """Si el tramo resuelto no aparece en el detalle BD, sigue sin petar."""
    desconocida = _arista(99, ModoTransporte.AUTOBUS)
    tramos, tarifa = construir_tramos_ruta([desconocida], _detalles_base())
    assert tarifa == 0.0  # sin tarifa conocida no suma
    assert tramos[0]["linea_nombre"] is None
    assert tramos[0]["origen_id"] is None
    assert tramos[0]["distancia_metros"] is None


def test_tramos_incluyen_datos_para_la_guia_paso_a_paso() -> None:
    """La GUI necesita origen/destino/distancia/tiempo para explicar el viaje."""
    tramos, _ = construir_tramos_ruta(
        [_arista(2, ModoTransporte.AUTOBUS)], _detalles_base()
    )
    tramo = tramos[0]
    assert tramo["origen_id"] == 2
    assert tramo["destino_id"] == 5
    assert tramo["distancia_metros"] == pytest.approx(1200.0)
    assert tramo["tiempo_base_min"] == pytest.approx(8.0)


def test_resumir_camino_en_humano() -> None:
    tramos, _ = construir_tramos_ruta(
        [
            _arista(1, ModoTransporte.PIE),
            _arista(2, ModoTransporte.AUTOBUS),
        ],
        _detalles_base(),
    )
    pasos = resumir_camino_en_humano(tramos)
    assert "Camina" in pasos[0]
    assert "MAÑONGO" in pasos[1]


def test_resumir_camino_vacio_devuelve_punto_unico() -> None:
    pasos = resumir_camino_en_humano([])
    assert pasos == ["📍 Partida y llegada en el mismo punto"]


def test_tarifa_legal_es_medio_dolar_por_abordaje() -> None:
    """La tarifa pública de Maracaibo no depende del valor demo de la BD."""
    assert TARIFA_PASAJE_USD == 0.5
    assert TARIFA_PASAJE_BS == 200.0


def test_tramos_bus_reportan_tarifa_en_ambas_monedas() -> None:
    """La GUI necesita Bs y USD para cada abordaje."""
    tramos, _ = construir_tramos_ruta(
        [_arista(2, ModoTransporte.AUTOBUS)], _detalles_base()
    )
    assert tramos[0]["tarifa_bolivares"] == pytest.approx(TARIFA_PASAJE_BS)
    assert tramos[0]["tarifa_usd"] == pytest.approx(TARIFA_PASAJE_USD)

    tramos_pie, _ = construir_tramos_ruta(
        [_arista(1, ModoTransporte.PIE)], _detalles_base()
    )
    assert tramos_pie[0]["tarifa_usd"] == 0.0
    assert tramos_pie[0]["tarifa_bolivares"] is None


def test_contar_abordajes_ignora_los_tramos_a_pie() -> None:
    tramos, total = construir_tramos_ruta(
        [
            _arista(1, ModoTransporte.PIE),
            _arista(2, ModoTransporte.AUTOBUS),
            _arista(3, ModoTransporte.AUTOBUS),
            _arista(4, ModoTransporte.PIE),
        ],
        _detalles_base(),
    )
    assert contar_abordajes(tramos) == 2
    assert total == pytest.approx(contar_abordajes(tramos) * TARIFA_PASAJE_BS)