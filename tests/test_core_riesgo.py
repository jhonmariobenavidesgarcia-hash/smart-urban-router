"""
tests/test_core_riesgo.py

Pruebas de la matemática de riesgo (core/riesgo.py). Funciones puras: sin BD.
"""

import pytest

from core.models import ModoTransporte
from core.riesgo import (
    advertir_tramo_riesgoso,
    multiplicador_riesgo,
    nivel_riesgo_efectivo,
)


def test_perfil_rapido_no_penaliza() -> None:
    """Con preferencia_seguridad=False el multiplicador es siempre 1.0."""
    assert multiplicador_riesgo(5, 5, False, ModoTransporte.PIE, False) == 1.0


def test_escala_de_penalizacion() -> None:
    assert multiplicador_riesgo(1, 0, True, ModoTransporte.PIE, True) == 1.0
    assert multiplicador_riesgo(2, 0, True, ModoTransporte.PIE, True) == pytest.approx(1.8)
    assert multiplicador_riesgo(3, 0, True, ModoTransporte.PIE, True) == pytest.approx(2.6)
    assert multiplicador_riesgo(4, 0, True, ModoTransporte.PIE, True) == pytest.approx(3.4)


def test_nivel_5_es_casi_intransitable() -> None:
    assert multiplicador_riesgo(5, 0, True, ModoTransporte.PIE, True) == pytest.approx(10.0)
    assert multiplicador_riesgo(0, 5, True, ModoTransporte.AUTOBUS, True) == pytest.approx(10.0)


def test_sin_pavimento_penaliza_extra_a_pie() -> None:
    a_pie = multiplicador_riesgo(3, 0, False, ModoTransporte.PIE, True)
    en_bus = multiplicador_riesgo(3, 0, False, ModoTransporte.AUTOBUS, True)
    assert a_pie == pytest.approx(2.6 * 2.0)
    assert en_bus == pytest.approx(2.6)


def test_nivel_efectivo_toma_el_peor() -> None:
    assert nivel_riesgo_efectivo(1, 4) == 4
    assert nivel_riesgo_efectivo(5, 0) == 5
    assert nivel_riesgo_efectivo(0, 0) == 1  # mínimo 1


def test_aviso_solo_para_riesgo_alto() -> None:
    assert advertir_tramo_riesgoso("a pie", 2, 0, True) is None
    aviso = advertir_tramo_riesgoso("de la línea MAÑONGO", 0, 5, False)
    assert aviso is not None
    assert "Aviso de Seguridad" in aviso
    assert "sin asfaltar" in aviso
