"""
tests/test_ai_prediccion.py

Pruebas de la IA nativa (`ai/prediccion.py`): el estimador horario (hora pico
de Maracaibo), el factor combinado con congestión/clima, y el resumen de
estado de la red. Funciones puras: sin BD, sin red.
"""

from __future__ import annotations

import pytest

from ai.prediccion import (
    es_hora_pico,
    estimar_factor,
    factor_horario,
    resumen_estado_red,
)


# ---------------------------------------------------------------------------
# factor_horario
# ---------------------------------------------------------------------------

def test_pico_manana_laboral_penaliza() -> None:
    assert factor_horario(hora=7, dia_semana=0) == pytest.approx(1.35)


def test_pico_salida_laboral_penaliza_mas() -> None:
    assert factor_horario(hora=17, dia_semana=4) == pytest.approx(1.40)


def test_fin_de_semana_no_tiene_pico() -> None:
    assert factor_horario(hora=8, dia_semana=6) == pytest.approx(1.05)


def test_noche_finde_sigue_siendo_suave() -> None:
    assert factor_horario(hora=23, dia_semana=3) == pytest.approx(1.05)


# ---------------------------------------------------------------------------
# es_hora_pico
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    "hora,dia,esperado",
    [
        (8, 1, True),    # martes a las 8 -> pico
        (18, 4, True),   # viernes a las 18 -> pico
        (12, 2, False),  # mediodía laboral -> no pico
        (8, 6, False),   # domingo a las 8 -> no pico
        (23, 0, False),  # lunes de madrugada -> no pico
    ],
)
def test_es_hora_pico(hora: int, dia: int, esperado: bool) -> None:
    assert es_hora_pico(hora, dia) is esperado


# ---------------------------------------------------------------------------
# estimar_factor
# ---------------------------------------------------------------------------

def test_factor_siempre_dentro_de_rango() -> None:
    # Congestión 1.0 + tormenta + pico laboral -> debe acotarse a 5.0.
    factor = estimar_factor(
        nivel_congestion=1.0, clima="tormenta", hora=17, dia_semana=1
    )
    assert 0.5 <= factor <= 5.0

    # Sin contexto -> base cercano a 1.0.
    assert estimar_factor() == pytest.approx(1.0)


def test_factor_crece_con_congestion_y_clima() -> None:
    base = estimar_factor(nivel_congestion=0.0, clima="despejado")
    con_lluvia = estimar_factor(nivel_congestion=0.0, clima="lluvia")
    con_congestion = estimar_factor(nivel_congestion=0.8, clima="despejado")
    assert base < con_lluvia < con_congestion


def test_clima_desconocido_usa_ajuste_por_defecto() -> None:
    assert estimar_factor(clima="huracán") == estimar_factor(clima="otro")


# ---------------------------------------------------------------------------
# resumen_estado_red
# ---------------------------------------------------------------------------

def test_resumen_estado_red_incluye_grafo_y_hora_pico() -> None:
    resumen = resumen_estado_red(
        total_nodos=10,
        total_tramos=26,
        total_lineas=4,
        total_paradas_flexibles=1,
        hora=18,
        dia_semana=3,
    )
    assert resumen["grafo"] == {
        "nodos": 10,
        "tramos": 26,
        "lineas": 4,
        "paradas_flexibles": 1,
        "reportes_activos": 0,
        "zonas_precaucion": 0,
    }
    assert resumen["ahora"]["hora_pico"] is True
    assert 0.5 <= resumen["factor_eta_sugerido"] <= 5.0