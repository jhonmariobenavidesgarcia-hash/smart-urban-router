"""
tests/test_nacimiento_solicitudes.py

Pruebas de las funciones puras que gobiernan el "nacimiento" ciudadano y el
agrupamiento del mapa de calor. No tocan base de datos ni HTTP.
"""

from __future__ import annotations

import datetime as dt

from database.social_repository import (
    _agrupar_focos,
    _evaluar_nacimiento,
    _haversine_m,
)

AHORA = dt.datetime(2026, 11, 8, 12, 0, tzinfo=dt.timezone.utc)


def test_nace_por_apoyos() -> None:
    progreso = _evaluar_nacimiento(
        apoyos=5,
        creado_en=AHORA - dt.timedelta(days=1),
        ahora=AHORA,
        apoyos_objetivo=5,
        dias_objetivo=14,
    )
    assert progreso["puede_nacer"] is True
    assert progreso["motivo_nacimiento"] == "APOYOS"
    assert progreso["apoyos_faltantes"] == 0
    assert progreso["progreso_apoyos"] == 1.0


def test_nace_por_tiempo() -> None:
    progreso = _evaluar_nacimiento(
        apoyos=0,
        creado_en=AHORA - dt.timedelta(days=15),
        ahora=AHORA,
        apoyos_objetivo=5,
        dias_objetivo=14,
    )
    assert progreso["puede_nacer"] is True
    assert progreso["motivo_nacimiento"] == "TIEMPO"
    assert progreso["dias_faltantes"] == 0
    assert progreso["progreso_tiempo"] == 1.0


def test_todavia_no_nace() -> None:
    progreso = _evaluar_nacimiento(
        apoyos=2,
        creado_en=AHORA - dt.timedelta(days=3),
        ahora=AHORA,
        apoyos_objetivo=5,
        dias_objetivo=14,
    )
    assert progreso["puede_nacer"] is False
    assert progreso["motivo_nacimiento"] is None
    assert progreso["apoyos_faltantes"] == 3
    assert progreso["dias_faltantes"] == 11
    assert progreso["progreso_apoyos"] == 0.4


def test_acepta_fecha_iso() -> None:
    progreso = _evaluar_nacimiento(
        apoyos=1,
        creado_en="2026-11-07T12:00:00+00:00",
        ahora=AHORA,
        apoyos_objetivo=5,
        dias_objetivo=14,
    )
    assert progreso["dias_transcurridos"] == 1
    assert progreso["puede_nacer"] is False


def test_haversine_escala_metros() -> None:
    # ~111 km por grado de latitud.
    distancia = _haversine_m(10.0, -71.0, 11.0, -71.0)
    assert 110_000 < distancia < 112_500


def test_agrupar_focos_cercanos_y_lejanos() -> None:
    solicitudes = [
        {"id": 1, "lat": 10.6254, "lon": -71.6124, "apoyos": 3, "puede_nacer": False},
        {"id": 2, "lat": 10.6256, "lon": -71.6120, "apoyos": 1, "puede_nacer": True},
        {"id": 3, "lat": 10.6410, "lon": -71.6065, "apoyos": 0, "puede_nacer": False},
    ]
    focos = _agrupar_focos(solicitudes, radio_metros=300.0)

    assert len(focos) == 2
    cercano = next(f for f in focos if 1 in f["ids"])
    assert set(cercano["ids"]) == {1, 2}
    assert cercano["total_solicitudes"] == 2
    assert cercano["apoyos"] == 4
    assert cercano["puede_nacer"] is True
    assert cercano["solicitud_nacible_id"] == 2
    # El centroide ponderado debe quedar más cerca del punto con más apoyos.
    assert abs(cercano["lat"] - 10.6254) < abs(cercano["lat"] - 10.6256)


def test_agrupar_focos_ignora_sin_coordenadas() -> None:
    focos = _agrupar_focos(
        [{"id": 9, "lat": None, "lon": None, "apoyos": 2, "puede_nacer": False}]
    )
    assert focos == []
