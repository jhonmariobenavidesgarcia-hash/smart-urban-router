"""
ai/dynamic_weights.py

Responsabilidad ÚNICA (siguiente iteración): calcular/actualizar el
`peso_dinamico` de cada tramo según tráfico, clima y factor peatonal.

PENDIENTE DE IMPLEMENTAR. Se deja la firma esperada para que la capa 4
(api/main.py) y la capa 1 (database) ya puedan integrarse contra esta
interfaz sin bloquear el desarrollo en paralelo.
"""

from __future__ import annotations

from typing import Protocol


class EstimadorPesoDinamico(Protocol):
    """Contrato que debe cumplir cualquier estrategia de pesos dinámicos."""

    async def estimar_factor(
        self,
        tramo_id: int,
        nivel_congestion: float,
        clima: str,
    ) -> float:
        """
        Devuelve el factor multiplicador (>= 0.5, <= 5.0 recomendado) que se
        aplicará sobre `tiempo_base_min` para obtener el peso real de la
        arista en el grafo.
        """
        ...


_FACTOR_CLIMA: dict[str, float] = {
    "despejado": 0.0,
    "lluvia": 0.15,
    "tormenta": 0.35,
    "nieve": 0.5,
}

_FACTOR_MIN = 0.5
_FACTOR_MAX = 5.0


async def actualizar_peso_dinamico(
    tramo_id: int,
    nivel_congestion: float,
    clima: str,
) -> float:
    """
    Implementación mínima (placeholder) sin modelo real: combina un factor
    lineal de congestión con un ajuste fijo por clima, acotado a un rango
    seguro. Reemplazar por el modelo predictivo real en la siguiente
    iteración (`EstimadorPesoDinamico`).

    Args:
        tramo_id: id del tramo afectado (reservado para el modelo real,
            que podría usarlo para consultar históricos propios del tramo).
        nivel_congestion: valor entre 0.0 (fluido) y 1.0 (colapsado).
        clima: condición climática reportada (ver `_FACTOR_CLIMA`).

    Returns:
        Factor multiplicador a aplicar sobre `tiempo_base_min`, acotado
        entre `_FACTOR_MIN` y `_FACTOR_MAX`.
    """
    del tramo_id  # no usado en el placeholder; reservado para el modelo real

    factor_base = 1.0
    factor_congestion = max(0.0, min(nivel_congestion, 1.0)) * 0.5
    factor_clima = _FACTOR_CLIMA.get(clima.lower(), 0.1)

    factor = factor_base + factor_congestion + factor_clima
    factor = max(_FACTOR_MIN, min(factor, _FACTOR_MAX))

    return round(factor, 2)
