"""
api/enrich.py

Responsabilidad ÚNICA: enriquecer un `RouteResult` (listo en RAM por el solver)
con la información que la GUI y el bot necesitan para ser útiles: geometría
(coordenadas por tramo), nombre de línea y tarifa. Netamente funciones puras:
recibe las aristas resueltas + los detalles ya consultados desde BD y devuelve
la estructura de respuesta; no toca ni la BD ni el solver. Así es testeable sin
infraestructura real.
"""

from __future__ import annotations

from typing import Dict, List

from core.models import Arista, ModoTransporte
from core.riesgo import advertir_tramo_riesgoso

# Tarifa legal del transporte público en Maracaibo: US$ 0,50 por persona y
# abordaje. Antes cada línea de la BD demostraba un valor distinto (0,55–0,80
# Bs) y el total de una ruta salía 1,85 Bs, contradictorio con el pasaje real.
# Normalizamos AQUÍ (una sola fuente de verdad) para que API y GUI coincidan.
# La tasa de conversión se replica en gui/static/config.js para que la interfaz
# pueda mostrar ambos importes sin otra llamada al backend.
TARIFA_PASAJE_USD = 0.50
TASA_CAMBIO_BS_POR_USD = 400.0
TARIFA_PASAJE_BS = round(TARIFA_PASAJE_USD * TASA_CAMBIO_BS_POR_USD, 2)


def construir_tramos_ruta(
    aristas_ruta: List[Arista],
    detalles_tramos: Dict[int, dict],
) -> tuple[List[dict], float]:
    """
    Construye la lista `tramos_ruta` (segmentos dibujables en el mapa) y la
    tarifa total en bolívares de la ruta.

    Reglas venezolanas:
      - Los tramos a pie (PIE) no cobran tarifa.
      - Cada ABORDAJE de bus (AUTOBUS) cuesta US$ 0,50 (Bs 200 a la tasa de
        referencia), sin importar la línea: es tarifa pública, no tarifa demo.
      - Se cobra UNA vez por abordaje: tramos consecutivos de la misma línea
        cuentan como un solo pasaje; al cambiar de línea (transbordo) o al
        bajarse y volver a subir (hay un tramo a pie en medio), se paga de nuevo.

    Args:
        aristas_ruta: aristas de la ruta óptima (tienen `tramo_id` y `modo`).
        detalles_tramos: {tramo_id: detalle} devuelto por
            `database.catastro_repository.detalle_tramos`.

    Returns:
        (tramos_ruta, tarifa_total_bolivares) donde cada tramo_ruta es:
        {tramo_id, modo, linea_id, linea_nombre, tarifa_bolivares, tarifa_usd, coords}.
    """
    tramos_ruta: List[dict] = []
    tarifa_total = 0.0
    linea_anterior: int | None = None

    for arista in aristas_ruta:
        if arista.tramo_id is None:
            continue
        detalle = detalles_tramos.get(arista.tramo_id, {})
        linea_id = detalle.get("linea_id")
        if arista.modo == ModoTransporte.AUTOBUS:
            # Sin detalle en BD no sabemos ni siquiera la línea: no cobramos.
            tarifa = TARIFA_PASAJE_BS if detalle else None
            tarifa_usd = TARIFA_PASAJE_USD if detalle else 0.0
        else:
            tarifa = None
            tarifa_usd = 0.0

        tramos_ruta.append(
            {
                "tramo_id": arista.tramo_id,
                "modo": arista.modo.value,
                "linea_id": linea_id,
                "linea_nombre": detalle.get("linea_nombre"),
                "tarifa_bolivares": tarifa,
                "tarifa_usd": tarifa_usd,
                "nivel_riesgo_peatonal": arista.nivel_riesgo_peatonal,
                "nivel_peligro_zona": arista.nivel_peligro_zona,
                "pavimentado": arista.pavimentado,
                "origen_id": detalle.get("origen_id"),
                "destino_id": detalle.get("destino_id"),
                "distancia_metros": detalle.get("distancia_metros"),
                "tiempo_base_min": detalle.get("tiempo_base_min"),
                "coords": detalle.get("coords", []),
            }
        )

        if arista.modo == ModoTransporte.AUTOBUS:
            if tarifa is not None and linea_id != linea_anterior:
                tarifa_total += tarifa
            linea_anterior = linea_id
        else:
            # Bajarse y seguir a pie corta el "mismo pasaje".
            linea_anterior = None

    return tramos_ruta, round(tarifa_total, 2)


def contar_abordajes(tramos_ruta: List[dict]) -> int:
    """Número de veces que el pasajero paga (o muestra el QR del pase)."""
    anterior: int | None = None
    total = 0
    for tramo in tramos_ruta:
        if tramo["modo"] != "AUTOBUS":
            anterior = None
            continue
        if tramo.get("tarifa_bolivares") is not None and tramo["linea_id"] != anterior:
            total += 1
        anterior = tramo["linea_id"]
    return total


def advertencias_seguridad(aristas_ruta: List[Arista], maximo: int = 2) -> List[str]:
    """
    Genera avisos preventivos para los tramos de riesgo de la ruta elegida.
    Se limita a `maximo` avisos para no saturar al usuario.
    """
    avisos: List[str] = []
    for arista in aristas_ruta:
        if len(avisos) >= maximo:
            break
        nombre = (
            f"de la línea {arista.nombre_linea}" if arista.nombre_linea else "a pie"
        )
        aviso = advertir_tramo_riesgoso(
            nombre=nombre,
            nivel_riesgo_peatonal=arista.nivel_riesgo_peatonal,
            nivel_peligro_zona=arista.nivel_peligro_zona,
            pavimentado=arista.pavimentado,
        )
        if aviso:
            avisos.append(aviso)
    return avisos


def resumir_camino_en_humano(tramos_ruta: List[dict]) -> List[str]:
    """
    Pasos legibles para el usuario: 'Camina 500 m', 'Toma la línea MAÑONGO',
    'Transbordo en X'... Este resumen es texto plano original (sin depender de
    plantillas ni textos de terceros).
    """
    pasos: List[str] = []
    for tramo in tramos_ruta:
        modo = tramo["modo"]
        linea = tramo["linea_nombre"]
        if modo == "PIE":
            pasos.append("🚶 Camina hasta la parada siguiente")
        elif linea:
            pasos.append(f"🚌 Toma la línea {linea}")
        else:
            pasos.append("🚌 Sube al autobús")
    if not pasos:
        pasos.append("📍 Partida y llegada en el mismo punto")
    return pasos