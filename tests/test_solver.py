"""
tests/test_solver.py

Pruebas unitarias del motor D'Esopo-Pape (core/solver.py). Grafo 100% en
memoria: no requiere base de datos.
"""

from core.models import Arista, Grafo, ModoTransporte
from core.solver import DesopoPapeSolver

import pytest


def _grafo_ejemplo() -> Grafo:
    """
    Grafo de prueba:

        1 --(5, PIE)--> 2 --(2, PIE)--> 3
        1 --(1, PIE)--> 4 --(1, AUTOBUS)--> 3

    La ruta óptima 1 -> 3 debe ir por 4 (costo 2), no por 2 (costo 7).
    """
    return {
        1: [
            Arista(destino_id=2, peso=5.0, modo=ModoTransporte.PIE),
            Arista(destino_id=4, peso=1.0, modo=ModoTransporte.PIE),
        ],
        2: [Arista(destino_id=3, peso=2.0, modo=ModoTransporte.PIE)],
        4: [Arista(destino_id=3, peso=1.0, modo=ModoTransporte.AUTOBUS)],
        3: [],
    }


def test_encuentra_la_ruta_mas_corta_no_la_mas_directa() -> None:
    solver = DesopoPapeSolver(_grafo_ejemplo())
    resultado = solver.calcular_ruta(origen_id=1, destino_id=3)

    assert resultado.encontrada is True
    assert resultado.distancia_total_min == 2.0
    assert resultado.nodos_ruta == [1, 4, 3]


def test_nodo_inalcanzable_devuelve_no_encontrada() -> None:
    grafo: Grafo = {1: [], 2: []}
    solver = DesopoPapeSolver(grafo)
    resultado = solver.calcular_ruta(origen_id=1, destino_id=2)

    assert resultado.encontrada is False
    assert resultado.distancia_total_min == float("inf")
    assert resultado.nodos_ruta == []


def test_origen_igual_destino() -> None:
    solver = DesopoPapeSolver(_grafo_ejemplo())
    resultado = solver.calcular_ruta(origen_id=1, destino_id=1)

    assert resultado.encontrada is True
    assert resultado.distancia_total_min == 0.0
    assert resultado.nodos_ruta == [1]


def _grafo_con_riesgo() -> Grafo:
    """
    1 -> 2 (peso 5) -> 3 (peso 1)            ruta corta pero sin riesgo
    1 -> 4 (peso 1, factor_riesgo 10) -> 3   ruta rápida pero por zona de riesgo
    """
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


def test_perfil_rapido_toma_la_ruta_mas_corta() -> None:
    solver = DesopoPapeSolver(_grafo_con_riesgo())
    resultado = solver.calcular_ruta(1, 3, preferencia_seguridad=False)

    assert resultado.nodos_ruta == [1, 4, 3]
    assert resultado.distancia_total_min == pytest.approx(2.0)


def test_perfil_seguro_evita_la_zona_de_riesgo() -> None:
    solver = DesopoPapeSolver(_grafo_con_riesgo())
    resultado = solver.calcular_ruta(1, 3, preferencia_seguridad=True)

    assert resultado.nodos_ruta == [1, 2, 3]
    # El tiempo reportado sigue siendo el REAL (6 min), no el penalizado.
    assert resultado.distancia_total_min == pytest.approx(6.0)
    assert resultado.nivel_riesgo_max == 1


def test_perfil_seguro_reporta_riesgo_residual_si_no_hay_alternativa() -> None:
    grafo: Grafo = {
        1: [
            Arista(
                destino_id=2,
                peso=1.0,
                modo=ModoTransporte.PIE,
                nivel_peligro_zona=5,
                factor_riesgo=10.0,
            )
        ],
        2: [],
    }
    solver = DesopoPapeSolver(grafo)
    resultado = solver.calcular_ruta(1, 2, preferencia_seguridad=True)

    assert resultado.encontrada is True
    assert resultado.nivel_riesgo_max == 5


# ---------------------------------------------------------------------------
# Enrutado multinodo (waypoints)
# ---------------------------------------------------------------------------

def _grafo_para_waypoints() -> Grafo:
    """
    1 --2--> 2 --2--> 3 --2--> 4
    1 --1--> 4                (atajo directo y barato que NO pasa por 2 ni 3)

    La ruta óptima simple 1->4 usa el atajo (1 min). Pedir waypoints
    obliga a desviarse: 1->2->3->4 = 6 min.
    """
    return {
        1: [
            Arista(destino_id=2, peso=2.0, modo=ModoTransporte.PIE),
            Arista(destino_id=4, peso=1.0, modo=ModoTransporte.AUTOBUS),
        ],
        2: [Arista(destino_id=3, peso=2.0, modo=ModoTransporte.PIE)],
        3: [Arista(destino_id=4, peso=2.0, modo=ModoTransporte.PIE)],
        4: [],
    }


def test_multinodo_obliga_a_pasar_por_el_waypoint() -> None:
    solver = DesopoPapeSolver(_grafo_para_waypoints())
    resultado = solver.calcular_ruta_multinodo([1, 3, 4])

    assert resultado.encontrada is True
    assert resultado.origen_id == 1
    assert resultado.destino_id == 4
    # Debe pasar por 3 (no puede usar el atajo directo 1->4).
    assert resultado.nodos_ruta == [1, 2, 3, 4]
    assert resultado.distancia_total_min == pytest.approx(6.0)


def test_multinodo_concatena_sin_duplicar_el_nodo_de_union() -> None:
    solver = DesopoPapeSolver(_grafo_para_waypoints())
    resultado = solver.calcular_ruta_multinodo([1, 2, 4])

    # 1->2 (2 min) + tramo 2->4 (2->3->4 = 4 min). El nodo 2 no se repite.
    assert resultado.nodos_ruta == [1, 2, 3, 4]
    assert resultado.distancia_total_min == pytest.approx(6.0)
    assert resultado.nodos_ruta.count(2) == 1


def test_multinodo_falla_si_algun_tramo_no_conecta() -> None:
    solver = DesopoPapeSolver(_grafo_para_waypoints())
    resultado = solver.calcular_ruta_multinodo([1, 2, 999])

    assert resultado.encontrada is False
    assert resultado.nodos_ruta == []


def test_multinodo_requiere_al_menos_dos_puntos() -> None:
    solver = DesopoPapeSolver(_grafo_para_waypoints())
    with pytest.raises(ValueError):
        solver.calcular_ruta_multinodo([1])
