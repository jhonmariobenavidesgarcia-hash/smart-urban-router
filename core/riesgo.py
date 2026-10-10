"""
core/riesgo.py

Responsabilidad ÚNICA: definir la matemática (pura, sin BD ni frameworks) con
la que un tramo se penaliza cuando el usuario pide una "Ruta Más Segura".

Idea: el motor D'Esopo-Pape no cambia su lógica; solo recibe pesos ya
penalizados. La penalización es un multiplicador sobre el tiempo base:

    Peso final = Tiempo Base × (1 + Factor Tráfico) × Multiplicador de Riesgo

Este módulo calcula ese `Multiplicador de Riesgo` a partir de:
    - el riesgo peatonal intrínseco del tramo (1..5),
    - el nivel de peligro de las zonas_precaucion que lo intersectan (1..5),
    - si el tramo está pavimentado o no,
    - el modo (a pie o bus).

Con el perfil "Ruta Rápida" el multiplicador es siempre 1.0 (ignora el riesgo).
"""

from __future__ import annotations

from core.models import ModoTransporte

NIVEL_RIESGO_MAX = 5

# Un tramo dentro de una zona de peligro máximo se vuelve casi intransitable.
MULTIPLICADOR_PELIGRO_EXTREMO = 10.0
# Escalón de penalización por cada punto de riesgo por debajo del extremo.
PASO_PENALIZACION_RIESGO = 0.8
# Penalización extra para tramos peatonales no pavimentados.
MULTIPLICADOR_SIN_PAVIMENTO = 2.0


def nivel_riesgo_efectivo(
    nivel_riesgo_peatonal: int,
    nivel_peligro_zona: int,
) -> int:
    """El riesgo de un tramo es el peor entre el propio y el de las zonas que cruza."""
    return max(int(nivel_riesgo_peatonal or 1), int(nivel_peligro_zona or 0))


def multiplicador_riesgo(
    nivel_riesgo_peatonal: int,
    nivel_peligro_zona: int,
    pavimentado: bool,
    modo: ModoTransporte,
    preferencia_seguridad: bool,
) -> float:
    """
    Multiplicador de penalización aplicado al peso de una arista.

    Con `preferencia_seguridad=False` devuelve 1.0 (perfil "Ruta Rápida").
    Con `preferencia_seguridad=True`:
        nivel 1 -> 1.0
        nivel 2 -> 1.8
        nivel 3 -> 2.6
        nivel 4 -> 3.4
        nivel 5 -> 10.0  (zona de peligro extremo)
    y si el tramo es peatonal y no está pavimentado, se duplica.
    """
    if not preferencia_seguridad:
        return 1.0

    nivel = nivel_riesgo_efectivo(nivel_riesgo_peatonal, nivel_peligro_zona)
    if nivel >= NIVEL_RIESGO_MAX:
        multiplicador = MULTIPLICADOR_PELIGRO_EXTREMO
    else:
        multiplicador = 1.0 + PASO_PENALIZACION_RIESGO * max(0, nivel - 1)

    if modo == ModoTransporte.PIE and not pavimentado:
        multiplicador *= MULTIPLICADOR_SIN_PAVIMENTO

    return round(multiplicador, 4)


def advertir_tramo_riesgoso(
    nombre: str,
    nivel_riesgo_peatonal: int,
    nivel_peligro_zona: int,
    pavimentado: bool,
) -> str | None:
    """
    Genera un aviso preventivo legible para el usuario si el tramo elegido
    atraviesa una zona de cuidado. Devuelve None si el tramo es seguro.
    """
    nivel = nivel_riesgo_efectivo(nivel_riesgo_peatonal, nivel_peligro_zona)
    if nivel < 3:
        return None

    motivos: list[str] = []
    if nivel_peligro_zona >= 4:
        motivos.append("reportes de baja iluminación o zona de cuidado")
    if not pavimentado:
        motivos.append("vías sin asfaltar")
    detalle = " y ".join(motivos) if motivos else "riesgo vial elevado"
    return (
        f"Aviso de Seguridad: el tramo {nombre} transita por una zona con "
        f"{detalle} (nivel {nivel}/5). Se sugiere recorrerlo antes del "
        f"anochecer o usar transporte directo."
    )
