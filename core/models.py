"""
core/models.py

Responsabilidad ÚNICA: definir las estructuras de datos en memoria que usa
el motor matemático (capa 2). Cero dependencias de base de datos, red o
frameworks web: este módulo debe poder importarse de forma completamente
aislada.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Dict, List, Optional


class ModoTransporte(str, Enum):
    """Modo de desplazamiento de un tramo del grafo."""

    PIE = "PIE"
    AUTOBUS = "AUTOBUS"


@dataclass(frozen=True, slots=True)
class Arista:
    """
    Representa una conexión dirigida entre dos nodos del grafo urbano.

    Attributes:
        destino_id: id del nodo de destino.
        peso: costo de la arista ya resuelto (minutos), incluyendo el
            ajuste de `peso_dinamico` calculado por la capa de IA.
        modo: modo de transporte de este tramo.
        tramo_id: id del tramo en BD, útil para reconstruir la ruta con
            geometría real (geom LineString) más adelante.
    """

    destino_id: int
    peso: float
    modo: ModoTransporte
    tramo_id: Optional[int] = None
    linea_id: Optional[int] = None
    nombre_linea: Optional[str] = None
    # --- Capa de seguridad vial (Fase social) ---
    nivel_riesgo_peatonal: int = 1
    nivel_peligro_zona: int = 0
    pavimentado: bool = True
    factor_riesgo: float = 1.0


# Grafo en RAM: nodo_id -> lista de aristas salientes
Grafo = Dict[int, List[Arista]]


@dataclass(slots=True)
class RouteResult:
    """Resultado del cálculo de ruta óptima entre dos nodos."""

    encontrada: bool
    origen_id: int
    destino_id: int
    distancia_total_min: float = float("inf")
    nodos_ruta: List[int] = field(default_factory=list)
    aristas_ruta: List[Arista] = field(default_factory=list)
    nodos_explorados: int = 0
    costo_percibido_min: float = float("inf")
    nivel_riesgo_max: int = 1

    def to_dict(self) -> dict:
        """Serializa el resultado para exponerlo vía la API REST (capa 4)."""
        return {
            "encontrada": self.encontrada,
            "origen_id": self.origen_id,
            "destino_id": self.destino_id,
            "distancia_total_min": (
                None if self.distancia_total_min == float("inf")
                else round(self.distancia_total_min, 2)
            ),
            "nodos_ruta": self.nodos_ruta,
            "modos_ruta": [arista.modo.value for arista in self.aristas_ruta],
            "nodos_explorados": self.nodos_explorados,
        }
