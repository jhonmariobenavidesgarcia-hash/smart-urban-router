"""
database/social_repository.py

Responsabilidad ÚNICA: persistencia de la capa social/participativa:
  - zonas_precaucion      (polígonos de cuidado)
  - reportes_comunitarios (alertas ciudadanas con caducidad)
  - usuarios_sociales     (reputación)

No calcula rutas ni expone HTTP; solo lee/escribe. La recarga del grafo tras
un reporte la orquesta el router (api/routers/social.py).
"""

from __future__ import annotations

import datetime as dt
from typing import Iterable, List

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from database.orm_models import (
    ReporteComunitario,
    SolicitudParada,
    Tramo,
    UsuarioSocial,
    ZonaPrecaucion,
)

# Caducidad por defecto (minutos) y factor de tráfico que un reporte aplica.
VIDA_POR_TIPO: dict[str, int] = {
    "PALO_DE_AGUA": 45,
    "INUNDACION_C1": 120,
    "TRANCA": 120,
    "PARADA_SATURADA": 30,
    "UNIDAD_EN_CAMINO": 15,
    "RIESGO": 240,
}

FACTOR_POR_TIPO: dict[str, float] = {
    "PALO_DE_AGUA": 2.5,
    "INUNDACION_C1": 3.0,
    "TRANCA": 2.5,
    "PARADA_SATURADA": 1.2,
    "UNIDAD_EN_CAMINO": 1.0,
    "RIESGO": 1.0,
}

RADIO_AFECTACION_METROS = 400.0


def _reputacion(confirmados: int, totales: int) -> float:
    if totales <= 0:
        return 0.0
    return round(confirmados / totales, 3)


# ---------------------------------------------------------------------------
# Usuarios / reputación
# ---------------------------------------------------------------------------

async def obtener_o_crear_usuario(
    session: AsyncSession,
    usuario_id: int | None,
    alias: str | None = None,
) -> UsuarioSocial:
    """Busca por usuario_id; si no existe, lo crea. Sin id, crea uno anónimo."""
    if usuario_id is not None:
        existente = await session.scalar(
            select(UsuarioSocial).where(UsuarioSocial.usuario_id == usuario_id)
        )
        if existente is not None:
            return existente
    usuario = UsuarioSocial(usuario_id=usuario_id, alias=alias)
    session.add(usuario)
    await session.flush()
    return usuario


async def perfil_usuario(session: AsyncSession, usuario_id: int) -> dict:
    """Perfil + reputación de un usuario (0 reportes si no existe)."""
    usuario = await session.scalar(
        select(UsuarioSocial).where(UsuarioSocial.usuario_id == usuario_id)
    )
    if usuario is None:
        return {
            "usuario_id": usuario_id,
            "alias": None,
            "reportes_totales": 0,
            "reportes_confirmados": 0,
            "reputacion": 0.0,
            "etiqueta": "Nuevo",
        }
    confiable = usuario.reputacion >= 0.7 and usuario.reportes_confirmados >= 3
    return {
        "usuario_id": usuario_id,
        "alias": usuario.alias,
        "reportes_totales": usuario.reportes_totales,
        "reportes_confirmados": usuario.reportes_confirmados,
        "reputacion": usuario.reputacion,
        "etiqueta": "Reportero Confiable" if confiable else "Vecino",
    }


# ---------------------------------------------------------------------------
# Zonas de precaución
# ---------------------------------------------------------------------------

async def listar_zonas_precaucion(session: AsyncSession) -> List[dict]:
    """Zonas de cuidado como polígonos GeoJSON (para pintarlas en el mapa)."""
    filas = await session.execute(
        select(
            ZonaPrecaucion.id,
            ZonaPrecaucion.nombre,
            ZonaPrecaucion.tipo_riesgo,
            ZonaPrecaucion.nivel_peligro,
            func.ST_AsGeoJSON(ZonaPrecaucion.geom).label("geojson"),
        ).order_by(ZonaPrecaucion.id)
    )
    return [
        {
            "id": id_,
            "nombre": nombre,
            "tipo_riesgo": tipo,
            "nivel_peligro": nivel,
            "geojson": geojson,
        }
        for id_, nombre, tipo, nivel, geojson in filas.all()
    ]


async def crear_zona_precaucion(
    session: AsyncSession,
    nombre: str,
    tipo_riesgo: str,
    nivel_peligro: int,
    anillo: Iterable[Iterable[float]],
) -> dict:
    """
    Crea una zona de precaución desde un anillo de coordenadas
    [[lat, lon], ...] (mínimo 4 puntos) y propaga el riesgo a los tramos
    que caen dentro.
    """
    puntos = [(float(lon), float(lat)) for lat, lon in anillo]
    if len(puntos) < 4:
        raise ValueError("El polígono necesita al menos 4 puntos (lat, lon).")
    if puntos[0] != puntos[-1]:
        puntos.append(puntos[0])
    wkt = "POLYGON((" + ", ".join(f"{lon} {lat}" for lon, lat in puntos) + "))"

    zona = ZonaPrecaucion(
        nombre=nombre,
        tipo_riesgo=tipo_riesgo,
        nivel_peligro=nivel_peligro,
        geom=f"SRID=4326;{wkt}",
    )
    session.add(zona)
    await session.flush()

    await session.execute(
        update(Tramo)
        .where(func.ST_Intersects(Tramo.geom, func.ST_GeomFromText(wkt, 4326)))
        .values(
            nivel_riesgo_peatonal=func.greatest(
                Tramo.nivel_riesgo_peatonal, int(nivel_peligro)
            )
        )
    )
    return {
        "id": zona.id,
        "nombre": zona.nombre,
        "tipo_riesgo": zona.tipo_riesgo,
        "nivel_peligro": zona.nivel_peligro,
    }


# ---------------------------------------------------------------------------
# Reportes comunitarios
# ---------------------------------------------------------------------------

async def crear_reporte(
    session: AsyncSession,
    usuario_id: int | None,
    tipo_alerta: str,
    lat: float,
    lon: float,
    descripcion: str | None = None,
) -> dict:
    """Inserta una alerta con caducidad automática según su tipo."""
    vida = VIDA_POR_TIPO.get(tipo_alerta, 45)
    ahora = dt.datetime.now(dt.timezone.utc)
    reporte = ReporteComunitario(
        usuario_id=usuario_id,
        tipo_alerta=tipo_alerta,
        geom=f"SRID=4326;POINT({lon} {lat})",
        descripcion=descripcion,
        confiabilidad_score=0.0,
        tiempo_vida_min=vida,
        creado_en=ahora,
        expira_en=ahora + dt.timedelta(minutes=vida),
    )
    session.add(reporte)
    await session.flush()

    if usuario_id is not None:
        usuario = await session.get(UsuarioSocial, usuario_id)
        if usuario is not None:
            usuario.reportes_totales += 1
            usuario.reputacion = _reputacion(
                usuario.reportes_confirmados, usuario.reportes_totales
            )

    return {
        "id": reporte.id,
        "tipo_alerta": reporte.tipo_alerta,
        "lat": lat,
        "lon": lon,
        "descripcion": reporte.descripcion,
        "confiabilidad_score": reporte.confiabilidad_score,
        "tiempo_vida_min": reporte.tiempo_vida_min,
        "expira_en": reporte.expira_en.isoformat(),
    }


async def feed_cerca(
    session: AsyncSession,
    lat: float,
    lon: float,
    radio_km: float = 3.0,
    limite: int = 50,
) -> List[dict]:
    """Alertas ACTIVAS en un radio, ordenadas por cercanía (feed geolocalizado)."""
    radio_metros = radio_km * 1000.0
    punto = func.ST_SetSRID(func.ST_MakePoint(lon, lat), 4326)
    distancia = func.ST_Distance(
        func.Geography(ReporteComunitario.geom), func.Geography(punto)
    )
    filas = await session.execute(
        select(
            ReporteComunitario.id,
            ReporteComunitario.usuario_id,
            ReporteComunitario.tipo_alerta,
            ReporteComunitario.descripcion,
            ReporteComunitario.confiabilidad_score,
            ReporteComunitario.votos_positivos,
            ReporteComunitario.votos_negativos,
            ReporteComunitario.expira_en,
            func.ST_Y(ReporteComunitario.geom).label("lat"),
            func.ST_X(ReporteComunitario.geom).label("lon"),
            distancia.label("distancia_m"),
        )
        .where(ReporteComunitario.expira_en > func.now())
        .where(distancia <= radio_metros)
        .order_by(distancia)
        .limit(limite)
    )
    return [
        {
            "id": id_,
            "usuario_id": usuario_id,
            "tipo_alerta": tipo,
            "descripcion": descripcion,
            "confiabilidad_score": conf,
            "votos_positivos": vp,
            "votos_negativos": vn,
            "expira_en": expira.isoformat() if expira else None,
            "lat": float(lat_),
            "lon": float(lon_),
            "distancia_metros": round(float(dist), 1),
        }
        for id_, usuario_id, tipo, descripcion, conf, vp, vn, expira, lat_, lon_, dist in filas.all()
    ]


async def confirmar_reporte(
    session: AsyncSession,
    reporte_id: int,
    es_valido: bool,
) -> dict:
    """Valida o desmiente un reporte y ajusta la reputación del autor."""
    reporte = await session.get(ReporteComunitario, reporte_id)
    if reporte is None:
        raise ValueError(f"El reporte {reporte_id} no existe.")

    if es_valido:
        reporte.votos_positivos += 1
        reporte.confiabilidad_score += 1.0
    else:
        reporte.votos_negativos += 1
        reporte.confiabilidad_score -= 1.5

    if es_valido and reporte.usuario_id is not None:
        usuario = await session.get(UsuarioSocial, reporte.usuario_id)
        if usuario is not None:
            usuario.reportes_confirmados += 1
            usuario.reputacion = _reputacion(
                usuario.reportes_confirmados, usuario.reportes_totales
            )

    return {
        "id": reporte.id,
        "confiabilidad_score": reporte.confiabilidad_score,
        "votos_positivos": reporte.votos_positivos,
        "votos_negativos": reporte.votos_negativos,
    }


async def contar_reportes_activos(session: AsyncSession) -> int:
    """Cantidad de alertas vigentes (para el panel de estado)."""
    total = await session.scalar(
        select(func.count())
        .select_from(ReporteComunitario)
        .where(ReporteComunitario.expira_en > func.now())
    )
    return int(total or 0)


# ---------------------------------------------------------------------------
# Efecto de un reporte sobre el grafo (tráfico)
# ---------------------------------------------------------------------------

async def aplicar_reporte_a_tramos(
    session: AsyncSession,
    lat: float,
    lon: float,
    factor: float,
    radio_metros: float = RADIO_AFECTACION_METROS,
) -> int:
    """
    Sube temporalmente `peso_dinamico` de los tramos cercanos al evento.
    Devuelve cuántos tramos fueron afectados (para recargar el grafo).
    """
    punto = func.ST_SetSRID(func.ST_MakePoint(lon, lat), 4326)
    resultado = await session.execute(
        update(Tramo)
        .where(
            func.ST_DWithin(
                func.Geography(Tramo.geom), func.Geography(punto), radio_metros
            )
        )
        .values(peso_dinamico=func.greatest(Tramo.peso_dinamico, float(factor)))
    )
    return int(resultado.rowcount or 0)


# ---------------------------------------------------------------------------
# Solicitudes de parada / línea (peticiones ciudadanas)
# ---------------------------------------------------------------------------

ESTADOS_SOLICITUD = ("PENDIENTE", "APROBADA", "RECHAZADA")


def _serializar_solicitud(fila) -> dict:
    id_, texto, linea, referencia, lat, lon, radio, estado, alias, apoyos, creado = fila
    return {
        "id": id_,
        "texto": texto,
        "linea_deseada": linea,
        "referencia": referencia,
        "lat": float(lat) if lat is not None else None,
        "lon": float(lon) if lon is not None else None,
        "radio_metros": float(radio) if radio is not None else 400.0,
        "estado": estado,
        "alias": alias,
        "apoyos": apoyos,
        "creado_en": creado.isoformat() if creado else None,
    }


async def crear_solicitud_parada(
    session: AsyncSession,
    texto: str,
    linea_deseada: str | None = None,
    referencia: str | None = None,
    lat: float | None = None,
    lon: float | None = None,
    radio_metros: float = 400.0,
    usuario_id: int | None = None,
    alias: str | None = None,
) -> dict:
    """Registra una petición de parada/línea. La ubica en el mapa si hay coords."""
    geom = None
    if lat is not None and lon is not None:
        geom = f"SRID=4326;POINT({lon} {lat})"

    solicitud = SolicitudParada(
        texto=texto,
        linea_deseada=linea_deseada,
        referencia=referencia,
        geom=geom,
        radio_metros=radio_metros,
        estado="PENDIENTE",
        usuario_id=usuario_id,
        alias=alias,
    )
    session.add(solicitud)
    await session.flush()

    return _serializar_solicitud(
        (
            solicitud.id,
            solicitud.texto,
            solicitud.linea_deseada,
            solicitud.referencia,
            lat,
            lon,
            solicitud.radio_metros,
            solicitud.estado,
            solicitud.alias,
            solicitud.apoyos,
            solicitud.creado_en,
        )
    )


async def listar_solicitudes_parada(
    session: AsyncSession,
    estado: str | None = None,
    limite: int = 50,
) -> List[dict]:
    """Lista las peticiones ciudadanas, más recientes primero."""
    consulta = select(
        SolicitudParada.id,
        SolicitudParada.texto,
        SolicitudParada.linea_deseada,
        SolicitudParada.referencia,
        func.ST_Y(SolicitudParada.geom).label("lat"),
        func.ST_X(SolicitudParada.geom).label("lon"),
        SolicitudParada.radio_metros,
        SolicitudParada.estado,
        SolicitudParada.alias,
        SolicitudParada.apoyos,
        SolicitudParada.creado_en,
    ).order_by(SolicitudParada.creado_en.desc())
    if estado is not None:
        consulta = consulta.where(SolicitudParada.estado == estado)

    filas = await session.execute(consulta.limit(limite))
    return [_serializar_solicitud(fila) for fila in filas.all()]


async def apoyar_solicitud(session: AsyncSession, solicitud_id: int) -> dict | None:
    """Suma un apoyo ciudadano a una solicitud; `None` si no existe."""
    solicitud = await session.get(SolicitudParada, solicitud_id)
    if solicitud is None:
        return None
    solicitud.apoyos += 1
    await session.flush()
    return {
        "id": solicitud.id,
        "apoyos": solicitud.apoyos,
        "estado": solicitud.estado,
    }
