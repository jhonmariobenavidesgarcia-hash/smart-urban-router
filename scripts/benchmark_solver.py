"""
scripts/benchmark_solver.py

"Que el cerebro procese cosas grandes": genera un grafo urbano sintético
(rejilla) de N nodos y mide cuánto tarda el motor D'Esopo-Pape en resolver
una ruta de esquina a esquina. Sirve para evidenciar que el núcleo escala
sin tocar PostgreSQL ni la red.

Uso:
    python scripts/benchmark_solver.py
    python scripts/benchmark_solver.py --lado 200      # 40.000 nodos
    python scripts/benchmark_solver.py --lado 300 --semilla 7
"""

from __future__ import annotations

import argparse
import random
import sys
import time
from pathlib import Path

# Permite ejecutar el script desde la raíz del proyecto o desde scripts/.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from core.models import Arista, Grafo, ModoTransporte  # noqa: E402
from core.solver import DesopoPapeSolver  # noqa: E402


def construir_rejilla(lado: int, semilla: int) -> Grafo:
    """Grafo tipo cuadrícula de lado x lado (dirigido, ida y vuelta por calle)."""
    azar = random.Random(semilla)
    nodos = lado * lado

    def id_de(fila: int, col: int) -> int:
        return fila * lado + col + 1

    grafo: Grafo = {id_de(f, c): [] for f in range(lado) for c in range(lado)}
    for fila in range(lado):
        for col in range(lado):
            actual = id_de(fila, col)

            def conectar(destino: int) -> None:
                peso_ida = azar.uniform(1.0, 10.0)
                grafo[actual].append(
                    Arista(destino_id=destino, peso=peso_ida, modo=ModoTransporte.PIE)
                )
                # Calle de doble sentido: siempre se puede volver.
                grafo[destino].append(
                    Arista(destino_id=actual, peso=peso_ida, modo=ModoTransporte.PIE)
                )

            if col + 1 < lado:
                conectar(id_de(fila, col + 1))
            if fila + 1 < lado:
                conectar(id_de(fila + 1, col))

    return grafo


def main() -> None:
    parser = argparse.ArgumentParser(description="Benchmark del motor D'Esopo-Pape.")
    parser.add_argument("--lado", type=int, default=100, help="Nodos por lado (default 100).")
    parser.add_argument("--semilla", type=int, default=42, help="Semilla aleatoria.")
    args = parser.parse_args()

    grafo = construir_rejilla(args.lado, args.semilla)
    total_nodos = len(grafo)
    total_aristas = sum(len(aristas) for aristas in grafo.values())
    origen, destino = 1, total_nodos

    solver = DesopoPapeSolver(grafo)
    inicio = time.perf_counter()
    resultado = solver.calcular_ruta(origen, destino)
    milisegundos = (time.perf_counter() - inicio) * 1000

    print(f"Nodos:            {total_nodos:,}")
    print(f"Aristas:          {total_aristas:,}")
    print(f"Origen -> destino: {origen} -> {destino}")
    print(f"Encontrada:       {resultado.encontrada}")
    print(f"Costo total:      {resultado.distancia_total_min:.2f} min")
    print(f"Nodos explorados: {resultado.nodos_explorados:,}")
    print(f"Salto de ruta:    {len(resultado.nodos_ruta):,} paradas")
    print(f"Tiempo de cálculo: {milisegundos:.1f} ms")


if __name__ == "__main__":
    main()