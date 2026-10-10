"""
tests/test_dynamic_weights.py

Pruebas unitarias de `ai/dynamic_weights.py` (capa 3). Sin BD ni red:
solo verifica la fórmula del factor de ajuste y sus límites de seguridad.
"""

import pytest

from ai.dynamic_weights import actualizar_peso_dinamico


@pytest.mark.asyncio
async def test_clima_despejado_sin_congestion_devuelve_factor_base() -> None:
    factor = await actualizar_peso_dinamico(
        tramo_id=1, nivel_congestion=0.0, clima="despejado"
    )
    assert factor == 1.0


@pytest.mark.asyncio
async def test_congestion_alta_aumenta_el_factor() -> None:
    factor_bajo = await actualizar_peso_dinamico(
        tramo_id=1, nivel_congestion=0.1, clima="despejado"
    )
    factor_alto = await actualizar_peso_dinamico(
        tramo_id=1, nivel_congestion=0.9, clima="despejado"
    )
    assert factor_alto > factor_bajo


@pytest.mark.asyncio
async def test_tormenta_aumenta_mas_el_factor_que_lluvia() -> None:
    factor_lluvia = await actualizar_peso_dinamico(
        tramo_id=1, nivel_congestion=0.5, clima="lluvia"
    )
    factor_tormenta = await actualizar_peso_dinamico(
        tramo_id=1, nivel_congestion=0.5, clima="tormenta"
    )
    assert factor_tormenta > factor_lluvia


@pytest.mark.asyncio
async def test_congestion_colapsada_y_nieve_coincide_con_la_formula_esperada() -> None:
    # factor_base 1.0 + congestion (1.0 * 0.5) + clima nieve (0.5) = 2.0
    factor = await actualizar_peso_dinamico(
        tramo_id=1, nivel_congestion=1.0, clima="nieve"
    )
    assert factor == 2.0


@pytest.mark.asyncio
async def test_congestion_fuera_de_rango_se_acota_a_0_1() -> None:
    """Valores fuera de [0, 1] no deben romper la fórmula ni el rango de salida."""
    factor_negativo = await actualizar_peso_dinamico(
        tramo_id=1, nivel_congestion=-5.0, clima="despejado"
    )
    factor_excesivo = await actualizar_peso_dinamico(
        tramo_id=1, nivel_congestion=50.0, clima="despejado"
    )
    assert factor_negativo == 1.0  # congestion clamped a 0.0
    assert factor_excesivo == 1.5  # congestion clamped a 1.0 -> +0.5

    assert 0.5 <= factor_negativo <= 5.0
    assert 0.5 <= factor_excesivo <= 5.0


@pytest.mark.asyncio
async def test_clima_desconocido_usa_factor_por_defecto() -> None:
    """Un clima no listado en `_FACTOR_CLIMA` no debe lanzar excepción."""
    factor = await actualizar_peso_dinamico(
        tramo_id=1, nivel_congestion=0.0, clima="huracan"
    )
    assert factor == pytest.approx(1.1)


@pytest.mark.asyncio
async def test_clima_es_insensible_a_mayusculas() -> None:
    factor_minuscula = await actualizar_peso_dinamico(
        tramo_id=1, nivel_congestion=0.2, clima="lluvia"
    )
    factor_mayuscula = await actualizar_peso_dinamico(
        tramo_id=1, nivel_congestion=0.2, clima="LLUVIA"
    )
    assert factor_minuscula == factor_mayuscula
