"""
ai/prediccion.py

Responsabilidad ÚNICA: IA nativa (100% local, sin nube) para estimar tiempos
de viaje y el estado de la red. Es una heurística que combina:
  - hora del día y día de semana   (trancas de la hora pico maracucho)
  - congestión reportada           (0.0 fluido - 1.0 colapsado)
  - clima                          (lluvia/tormenta ralentizan el bus)
Todo reglas puras y testeables; NO depende de Google Maps ni de una flota con
GPS (en Venezuela casi no hay): funciona con reportes comunitarios + patrones
horarios.

Nota: este es el primer peldaño del estimador; el contrato futuro ya está
declarado en `ai/dynamic_weights.py` (EstimadorPesoDinamico). Más adelante se
puede entrenar con el histórico de `reportes_trafico` y `historial_consultas`.
"""

from __future__ import annotations

from typing import Optional

# Ajuste fijo por clima (sumado al factor base)
_FACTOR_CLIMA = {
    "despejado": 0.0,
    "lluvia": 0.15,
    "tormenta": 0.35,
    "nieve": 0.5,
}
_FACTOR_CLIMA_DEFAULT = 0.1

_FACTOR_MIN = 0.5
_FACTOR_MAX = 5.0


def factor_horario(hora: int, dia_semana: int) -> float:
    """
    Factor multiplicador por hora del día y día de la semana (0=Lunes).

    Trancas típicas de Maracaibo (buses por puesto): 6:00-9:00 y 16:00-19:00
    de lunes a viernes; mediodía y noche con menos pero aún perceptible.
    """
    laboral = 0 <= dia_semana <= 4

    if laboral and (6 <= hora <= 9):
        return 1.35  # pico mañanero
    if laboral and (16 <= hora <= 19):
        return 1.40  # pico de salida
    if laboral and (10 <= hora <= 15):
        return 1.15  # mediodía con movimiento
    if laboral and (20 <= hora <= 22):
        return 1.20  # regreso nocturno
    return 1.05  # noche o fines de semana


def es_hora_pico(hora: int, dia_semana: int) -> bool:
    """True si el día/hora corresponde a horas de máxima tranca en Maracaibo."""
    laboral = 0 <= dia_semana <= 4
    return bool(laboral and ((6 <= hora <= 9) or (16 <= hora <= 19)))


def estimar_factor(
    nivel_congestion: float = 0.0,
    clima: str = "despejado",
    hora: Optional[int] = None,
    dia_semana: Optional[int] = None,
) -> float:
    """
    Factor multiplicador total del tiempo de viaje (>=0.5, <=5.0).

    Args:
        nivel_congestion: 0.0 = fluido, 1.0 = colapsado.
        clima: 'despejado', 'lluvia', 'tormenta', 'nieve' (u otro).
        hora: hora actual del dispositivo (0-23). None => sin ajuste horario.
        dia_semana: 0=Lunes..6=Domingo. None => sin ajuste horario.

    Returns:
        Factor a multiplicar sobre el tiempo base (minutos).
    """
    factor_congestion = max(0.0, min(nivel_congestion, 1.0)) * 0.5
    factor_clima = _FACTOR_CLIMA.get(clima.strip().lower(), _FACTOR_CLIMA_DEFAULT)

    factor = 1.0 + factor_congestion + factor_clima
    if hora is not None and dia_semana is not None:
        factor = factor * factor_horario(hora, dia_semana)

    return round(max(_FACTOR_MIN, min(factor, _FACTOR_MAX)), 2)


def resumen_estado_red(
    total_nodos: int,
    total_tramos: int,
    total_lineas: int,
    total_paradas_flexibles: int,
    hora: int,
    dia_semana: int,
    total_reportes_activos: int = 0,
    total_zonas_precaucion: int = 0,
) -> dict:
    """
    Panel de estado que ve la GUI (IA nativa): conteo del grafo + si ahora
    mismo es hora pico + el factor sugerido para estimar ETAs.
    """
    return {
        "grafo": {
            "nodos": total_nodos,
            "tramos": total_tramos,
            "lineas": total_lineas,
            "paradas_flexibles": total_paradas_flexibles,
            "reportes_activos": total_reportes_activos,
            "zonas_precaucion": total_zonas_precaucion,
        },
        "ahora": {
            "hora": hora,
            "dia_semana": dia_semana,
            "hora_pico": es_hora_pico(hora, dia_semana),
        },
        "factor_eta_sugerido": estimar_factor(
            nivel_congestion=0.0,
            clima="despejado",
            hora=hora,
            dia_semana=dia_semana,
        ),
    }