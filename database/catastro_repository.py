"""
database/catastro_repository.py

Responsabilidad ÚNICA: lecturas/escrituras del "catastro" urbano que la GUI
(capa nueva) necesita para dibujar el mapa: nodos, líneas, tramos con su
geometría y paradas flexibles. Sigue la misma convención que el resto de
`database/`: solo SQLAlchemy/SQL, sin lógica de negocio ni HTTP.
"""

from __future__ import annotations

import json
from typing import Dict, List

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from database.orm_models import Linea, Nodo, NodoFlexible, Tramo, ZonaPrecaucion


def _coords_desde_geojson(geojson: str | None) -> List[List[float]]:
    """
    Convierte el GeoJSON LineString de un tramo a una lista de pares
    [lat, lon] (orden geográfico para Leaflet). Devuelve [] si no hay geometría.
    """
    if not geojson:
        return []
    try:
        coordenadas = json.loads(geojson)["coordinates"]
    except (ValueError, KeyError, TypeError):
        return []
    return [[lat, lon] for lon, lat in coordenadas]


async def listar_nodos(session: AsyncSession) -> List[dict]:
    """Todos los nodos del grafo con sus coordenadas (lat/lon)."""
    filas = await session.execute(
        select(
            Nodo.id,
            Nodo.nombre,
            Nodo.tipo,
            func.ST_Y(Nodo.geom).label("lat"),
            func.ST_X(Nodo.geom).label("lon"),
        ).order_by(Nodo.id)
    )
    return [
        {"id": id_, "nombre": nombre, "tipo": tipo, "lat": float(lat), "lon": float(lon)}
        for id_, nombre, tipo, lat, lon in filas.all()
    ]


async def listar_lineas(session: AsyncSession) -> List[dict]:
    """Líneas de transporte con su tarifa en bolívares."""
    filas = await session.execute(
        select(Linea.id, Linea.nombre, Linea.tipo, Linea.tarifa_bolivares).order_by(Linea.id)
    )
    return [
        {"id": id_, "nombre": nombre, "tipo": tipo, "tarifa_bolivares": float(tarifa)}
        for id_, nombre, tipo, tarifa in filas.all()
    ]


async def listar_tramos(session: AsyncSession) -> List[dict]:
    """Todos los tramos con geometría, modo y, si aplica, nombre de línea."""
    return await _consultar_tramos(session, tramo_ids=None)


async def detalle_tramos(session: AsyncSession, tramo_ids: List[int]) -> Dict[int, dict]:
    """Solo los tramos con los ids dados -> {tramo_id: detalle}. Para enriquecer /calcular-ruta."""
    return await _consultar_tramos(session, tramo_ids=tramo_ids, como_mapa=True)


async def _consultar_tramos(
    session: AsyncSession,
    tramo_ids: List[int] | None,
    como_mapa: bool = False,
) -> List[dict] | Dict[int, dict]:
    consulta = select(
        Tramo.id,
        Tramo.origen_id,
        Tramo.destino_id,
        Tramo.modo,
        Tramo.distancia_metros,
        Tramo.tiempo_base_min,
        Tramo.peso_dinamico,
        Tramo.linea_id,
        Tramo.nivel_riesgo_peatonal,
        Tramo.pavimentado,
        Linea.nombre.label("linea_nombre"),
        Linea.tarifa_bolivares,
        func.ST_AsGeoJSON(Tramo.geom).label("geojson"),
    ).outerjoin(Linea, Linea.id == Tramo.linea_id)

    if tramo_ids is not None:
        consulta = consulta.where(Tramo.id.in_(tramo_ids))

    filas = await session.execute(consulta.order_by(Tramo.id))
    resultado: List[dict] = []
    for fila in filas.all():
        (
            id_, origen_id, destino_id, modo, dist, tiempo, peso,
            linea_id, nivel_riesgo, pavimentado, linea_nombre, tarifa, geojson,
        ) = fila
        resultado.append(
            {
                "id": id_,
                "origen_id": origen_id,
                "destino_id": destino_id,
                "modo": modo,
                "distancia_metros": float(dist),
                "tiempo_base_min": float(tiempo),
                "peso_dinamico": float(peso),
                "linea_id": linea_id,
                "linea_nombre": linea_nombre,
                "nivel_riesgo_peatonal": int(nivel_riesgo or 1),
                "pavimentado": bool(pavimentado),
                "tarifa_bolivares": float(tarifa) if tarifa is not None else None,
                "coords": _coords_desde_geojson(geojson),
            }
        )

    if como_mapa:
        return {item["id"]: item for item in resultado}
    return resultado


async def registrar_nodo_flexible(
    session: AsyncSession,
    nombre: str,
    lat: float,
    lon: float,
    reportado_por: str | None = None,
) -> dict:
    """Guarda una parada 'a la voz' reportada por un usuario (punto GPS)."""
    nuevo = NodoFlexible(
        nombre=nombre,
        geom=f"SRID=4326;POINT({lon} {lat})",
        reportado_por=reportado_por,
    )
    session.add(nuevo)
    await session.flush()
    return {"id": nuevo.id, "nombre": nuevo.nombre, "lat": lat, "lon": lon}


async def listar_nodos_flexibles(session: AsyncSession) -> List[dict]:
    """Paradas flexibles reportadas (para mostrarlas en el mapa de la GUI)."""
    filas = await session.execute(
        select(
            NodoFlexible.id,
            NodoFlexible.nombre,
            func.ST_Y(NodoFlexible.geom).label("lat"),
            func.ST_X(NodoFlexible.geom).label("lon"),
            NodoFlexible.reportado_por,
        ).order_by(NodoFlexible.id)
    )
    return [
        {
            "id": id_,
            "nombre": nombre,
            "lat": float(lat),
            "lon": float(lon),
            "reportado_por": reportado_por,
        }
        for id_, nombre, lat, lon, reportado_por in filas.all()
    ]


async def contar_red(session: AsyncSession) -> dict:
    """Conteos del grafo para el panel de estado de la GUI."""
    nodos = await session.scalar(select(func.count()).select_from(Nodo))
    tramos = await session.scalar(select(func.count()).select_from(Tramo))
    lineas = await session.scalar(select(func.count()).select_from(Linea))
    flexibles = await session.scalar(select(func.count()).select_from(NodoFlexible))
    zonas = await session.scalar(select(func.count()).select_from(ZonaPrecaucion))
    return {
        "nodos": int(nodos or 0),
        "tramos": int(tramos or 0),
        "lineas": int(lineas or 0),
        "paradas_flexibles": int(flexibles or 0),
        "zonas_precaucion": int(zonas or 0),
    }