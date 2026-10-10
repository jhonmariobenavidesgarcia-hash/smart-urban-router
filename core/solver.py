"""
core/solver.py

Responsabilidad ÚNICA: implementar el algoritmo D'Esopo-Pape (también
llamado "Pape-D'Esopo" o SLF/LLL con doble cola) para caminos mínimos de
fuente única, operando 100% en RAM sobre un grafo ya cargado.

Este módulo NO conoce PostgreSQL, FastAPI ni Telegram. Solo recibe un
`Grafo` (dict[int, list[Arista]]) y calcula distancias mínimas.

---------------------------------------------------------------------------
Por qué D'Esopo-Pape y no Dijkstra "de libro":
---------------------------------------------------------------------------
D'Esopo-Pape es un algoritmo de etiquetado (label-correcting), no un
algoritmo de etiquetado definitivo (label-setting) como Dijkstra clásico.
Permite pesos negativos (aunque no ciclos negativos) y en la práctica, para
grafos viales/urbanos dispersos, suele converger más rápido que Dijkstra
con heap binario porque evita el overhead de un heap y reinserta los nodos
de forma inteligente:

Cada nodo puede estar en 3 estados:
    - M0 (nunca visitado / fuera de la cola): nunca ha entrado a la cola.
    - M1 (en cola): está actualmente esperando ser procesado.
    - M2 (ya procesado / re-etiquetado): salió de la cola al menos una vez.

Regla de reinserción (el corazón del algoritmo):
    - Si el nodo destino está en M0 -> se inserta al FINAL de la deque
      (`append`), como en un BFS/Bellman-Ford normal.
    - Si el nodo destino está en M2 -> se inserta al INICIO de la deque
      (`appendleft`), porque ya sabemos que es "prometedor" (fue procesado
      antes y ahora mejoró su distancia), así se prioriza y se evita
      recomputar en cascada sobre datos obsoletos.
    - Si el nodo destino está en M1 -> no se hace nada, ya está en cola.
"""

from __future__ import annotations

import math
from collections import deque
from enum import IntEnum
from typing import Dict, List, Optional

from core.models import Arista, Grafo, RouteResult


class _EstadoNodo(IntEnum):
    """Estado de un nodo dentro del ciclo de vida del algoritmo."""

    NUNCA_VISITADO = 0  # M0
    EN_COLA = 1  # M1
    PROCESADO = 2  # M2


class DesopoPapeSolver:
    """
    Motor de caminos mínimos de fuente única sobre un grafo urbano disperso.

    Uso:
        >>> grafo: Grafo = {
        ...     1: [Arista(destino_id=2, peso=5.0, modo=ModoTransporte.PIE)],
        ...     2: [Arista(destino_id=3, peso=2.0, modo=ModoTransporte.PIE)],
        ... }
        >>> solver = DesopoPapeSolver(grafo)
        >>> resultado = solver.calcular_ruta(origen_id=1, destino_id=3)
        >>> resultado.distancia_total_min
        7.0
    """

    __slots__ = ("_grafo",)

    def __init__(self, grafo: Grafo) -> None:
        """
        Args:
            grafo: diccionario de adyacencia {nodo_id: [Arista, ...]}.
                Se asume que ya fue cargado en RAM (ver database/connection.py).
        """
        self._grafo = grafo

    def calcular_ruta(
        self,
        origen_id: int,
        destino_id: int,
        preferencia_seguridad: bool = False,
    ) -> RouteResult:
        """
        Calcula la ruta de costo mínimo entre `origen_id` y `destino_id`.

        Args:
            origen_id: id del nodo de partida.
            destino_id: id del nodo de llegada.
            preferencia_seguridad: si es True, aplica el perfil "Ruta Más
                Segura": el peso de cada arista se multiplica por su
                `factor_riesgo` (ver core/riesgo.py), de modo que el motor
                percibe las zonas de cuidado como más costosas y las rodea.

        Returns:
            RouteResult con la ruta reconstruida (lista de nodos y aristas)
            y la distancia total real en minutos. Si no existe camino,
            `encontrada` es False.
        """
        distancias: Dict[int, float] = {origen_id: 0.0}
        predecesores: Dict[int, Optional[int]] = {origen_id: None}
        arista_usada: Dict[int, Optional[Arista]] = {origen_id: None}
        estado: Dict[int, _EstadoNodo] = {origen_id: _EstadoNodo.EN_COLA}

        cola: deque[int] = deque([origen_id])
        nodos_explorados = 0

        while cola:
            nodo_actual = cola.popleft()
            estado[nodo_actual] = _EstadoNodo.PROCESADO
            nodos_explorados += 1

            distancia_actual = distancias[nodo_actual]

            for arista in self._grafo.get(nodo_actual, []):
                peso = arista.peso
                if preferencia_seguridad:
                    peso *= arista.factor_riesgo

                nueva_distancia = distancia_actual + peso
                mejor_distancia_conocida = distancias.get(
                    arista.destino_id, math.inf
                )

                if nueva_distancia < mejor_distancia_conocida:
                    distancias[arista.destino_id] = nueva_distancia
                    predecesores[arista.destino_id] = nodo_actual
                    arista_usada[arista.destino_id] = arista

                    estado_destino = estado.get(
                        arista.destino_id, _EstadoNodo.NUNCA_VISITADO
                    )

                    if estado_destino == _EstadoNodo.NUNCA_VISITADO:
                        cola.append(arista.destino_id)  # M0 -> al final
                    elif estado_destino == _EstadoNodo.PROCESADO:
                        cola.appendleft(arista.destino_id)  # M2 -> al inicio
                    # Si estaba EN_COLA (M1), no se reinserta: ya está pendiente.

                    estado[arista.destino_id] = _EstadoNodo.EN_COLA

        if destino_id not in distancias:
            return RouteResult(
                encontrada=False,
                origen_id=origen_id,
                destino_id=destino_id,
                nodos_explorados=nodos_explorados,
            )

        nodos_ruta, aristas_ruta = self._reconstruir_camino(
            predecesores, arista_usada, origen_id, destino_id
        )

        # Tiempo REAL (suma de pesos sin penalizar) vs. costo percibido por el
        # motor cuando se usa el perfil seguro.
        distancia_real = sum(arista.peso for arista in aristas_ruta)
        nivel_riesgo_max = max(
            (max(a.nivel_riesgo_peatonal, a.nivel_peligro_zona) for a in aristas_ruta),
            default=1,
        )

        return RouteResult(
            encontrada=True,
            origen_id=origen_id,
            destino_id=destino_id,
            distancia_total_min=distancia_real,
            nodos_ruta=nodos_ruta,
            aristas_ruta=aristas_ruta,
            nodos_explorados=nodos_explorados,
            costo_percibido_min=distancias[destino_id],
            nivel_riesgo_max=nivel_riesgo_max,
        )

    def calcular_ruta_multinodo(
        self,
        puntos: List[int],
        preferencia_seguridad: bool = False,
    ) -> RouteResult:
        """
        Calcula la ruta que pasa, EN ORDEN, por una secuencia de nodos
        (enrutado multinodo / waypoints): `puntos[0] -> puntos[1] -> ... ->
        puntos[-1]`.

        Se resuelve como una cadena de tramos fuente-destino independientes
        (cada uno vía D'Esopo-Pape) y se concatenan. En cada unión se evita
        duplicar el nodo y la arista compartidos.

        Args:
            puntos: secuencia de 2 o más ids de nodo. El primero es el
                origen y el último el destino; los del medio son vías o
                paradas intermedias obligatorias.
            preferencia_seguridad: igual que en `calcular_ruta`.

        Returns:
            Un único RouteResult con toda la ruta concatenada. Si algún
            tramo no tiene camino, `encontrada` es False y `nodos_ruta`
            queda vacío (nunca se devuelve una ruta parcial silenciosa).
        """
        if len(puntos) < 2:
            raise ValueError(
                "calcular_ruta_multinodo requiere al menos origen y destino."
            )

        nodos_totales: List[int] = []
        aristas_totales: List[Arista] = []
        nodos_explorados = 0

        for origen_parcial, destino_parcial in zip(puntos, puntos[1:]):
            tramo = self.calcular_ruta(
                origen_parcial, destino_parcial, preferencia_seguridad
            )
            if not tramo.encontrada:
                return RouteResult(
                    encontrada=False,
                    origen_id=puntos[0],
                    destino_id=puntos[-1],
                    nodos_explorados=nodos_explorados,
                )
            nodos_explorados += tramo.nodos_explorados

            if nodos_totales:
                # Se descarta el primer nodo del tramo: es la unión ya incluida.
                nodos_totales.extend(tramo.nodos_ruta[1:])
            else:
                nodos_totales.extend(tramo.nodos_ruta)
            aristas_totales.extend(tramo.aristas_ruta)

        distancia_real = sum(a.peso for a in aristas_totales)
        costo_percibido = sum(
            a.peso * (a.factor_riesgo if preferencia_seguridad else 1.0)
            for a in aristas_totales
        )
        nivel_riesgo_max = max(
            (max(a.nivel_riesgo_peatonal, a.nivel_peligro_zona) for a in aristas_totales),
            default=1,
        )

        return RouteResult(
            encontrada=True,
            origen_id=puntos[0],
            destino_id=puntos[-1],
            distancia_total_min=distancia_real,
            nodos_ruta=nodos_totales,
            aristas_ruta=aristas_totales,
            nodos_explorados=nodos_explorados,
            costo_percibido_min=costo_percibido,
            nivel_riesgo_max=nivel_riesgo_max,
        )

    @staticmethod
    def _reconstruir_camino(
        predecesores: Dict[int, Optional[int]],
        arista_usada: Dict[int, Optional[Arista]],
        origen_id: int,
        destino_id: int,
    ) -> tuple[List[int], List[Arista]]:
        """Reconstruye la secuencia de nodos y aristas desde destino a origen."""
        nodos_ruta: List[int] = []
        aristas_ruta: List[Arista] = []

        nodo_cursor: Optional[int] = destino_id
        while nodo_cursor is not None:
            nodos_ruta.append(nodo_cursor)
            arista = arista_usada.get(nodo_cursor)
            if arista is not None:
                aristas_ruta.append(arista)
            if nodo_cursor == origen_id:
                break
            nodo_cursor = predecesores.get(nodo_cursor)

        nodos_ruta.reverse()
        aristas_ruta.reverse()
        return nodos_ruta, aristas_ruta
