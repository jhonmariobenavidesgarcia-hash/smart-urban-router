"""
scripts/benchmark_repetido.py

Benchmark reproducible del motor D'Esopo-Pape con CALENTAMIENTO y REPETICIONES,
para reportar media, mediana, desviación estándar, mínimo, máximo y p95.

A diferencia de `benchmark_solver.py` (una sola ejecución), este script:
  - ejecuta N repeticiones medidas tras K ejecuciones de calentamiento;
  - mide solo el tiempo del solver en RAM (sin PostgreSQL ni red);
  - evalúa dos escenarios: el grafo real de Maracaibo (64 nodos) y un grafo
    sintético de rejilla de 300 x 300 = 90.000 nodos.

Uso:
    python scripts/benchmark_repetido.py
    python scripts/benchmark_repetido.py --reps 30 --calentamiento 5
"""

from __future__ import annotations

import argparse
import asyncio
import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from core.solver import DesopoPapeSolver  # noqa: E402
from scripts.benchmark_solver import construir_rejilla  # noqa: E402


def _percentil(valores: list[float], p: float) -> float:
    """Percentil por interpolación lineal (método inclusivo)."""
    ordenados = sorted(valores)
    if len(ordenados) == 1:
        return ordenados[0]
    pos = (len(ordenados) - 1) * (p / 100.0)
    base = int(pos)
    resto = pos - base
    if base + 1 >= len(ordenados):
        return ordenados[base]
    return ordenados[base] + resto * (ordenados[base + 1] - ordenados[base])


def medir(
    nombre: str,
    grafo: dict,
    origen: int,
    destino: int,
    reps: int,
    calentamiento: int,
) -> None:
    total_nodos = len(grafo)
    total_aristas = sum(len(a) for a in grafo.values())
    solver = DesopoPapeSolver(grafo)

    for _ in range(calentamiento):
        solver.calcular_ruta(origen, destino)

    tiempos: list[float] = []
    resultado = None
    for _ in range(reps):
        inicio = time.perf_counter()
        resultado = solver.calcular_ruta(origen, destino)
        tiempos.append((time.perf_counter() - inicio) * 1000.0)

    media = statistics.mean(tiempos)
    mediana = statistics.median(tiempos)
    desv = statistics.stdev(tiempos) if len(tiempos) > 1 else 0.0

    print(f"\n=== {nombre} ===")
    print(f"Nodos:            {total_nodos:,}")
    print(f"Aristas:          {total_aristas:,}")
    print(f"Ruta:             {origen} -> {destino} (encontrada={resultado.encontrada})")
    print(f"Repeticiones:     {reps} medidas + {calentamiento} de calentamiento")
    print(f"Media:            {media:.3f} ms")
    print(f"Mediana:          {mediana:.3f} ms")
    print(f"Desv. estandar:   {desv:.3f} ms")
    print(f"Minimo:           {min(tiempos):.3f} ms")
    print(f"Maximo:           {max(tiempos):.3f} ms")
    print(f"p95:              {_percentil(tiempos, 95):.3f} ms")


async def _cargar_grafo_real() -> dict:
    from database.connection import cargar_grafo_desde_bd, cerrar_conexiones

    grafo = await cargar_grafo_desde_bd()
    await cerrar_conexiones()
    return grafo


def main() -> None:
    parser = argparse.ArgumentParser(description="Benchmark con repeticiones del solver.")
    parser.add_argument("--reps", type=int, default=30, help="Repeticiones medidas (default 30).")
    parser.add_argument("--calentamiento", type=int, default=5, help="Ejecuciones de calentamiento (default 5).")
    parser.add_argument("--lado", type=int, default=300, help="Lado de la rejilla sintetica (default 300 = 90.000 nodos).")
    parser.add_argument("--semilla", type=int, default=42, help="Semilla del grafo sintetico (default 42).")
    args = parser.parse_args()

    print("Entorno de medicion")
    print(f"  Python: {sys.version.split()[0]}")
    print(f"  Repeticiones: {args.reps} | Calentamiento: {args.calentamiento}")

    grafo_real = asyncio.run(_cargar_grafo_real())
    # La ruta real 1 -> 9 existe en el grafo de Maracaibo (64 nodos).
    medir("Grafo real Maracaibo (PostGIS/Supabase)", grafo_real, 1, 9, args.reps, args.calentamiento)

    grafo_sintetico = construir_rejilla(args.lado, args.semilla)
    medir(
        f"Grafo sintetico rejilla {args.lado}x{args.lado}",
        grafo_sintetico,
        1,
        args.lado * args.lado,
        args.reps,
        args.calentamiento,
    )


if __name__ == "__main__":
    main()
