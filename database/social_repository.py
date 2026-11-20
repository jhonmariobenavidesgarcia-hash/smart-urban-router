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
import math
from typing import Iterable, List

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from database.orm_models import (
    NodoFlexible,
    ReporteComunitario,
    ReporteTrafico,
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


# Control de duplicados SIN migraciones: la demo no tiene tabla de votos ni
# autenticación. Guardamos en memoria quién ya votó/apoyó cada objetivo para
# que un doble clic (o un reintento del cliente) no infle confianza ni apoyos.
# Se reinicia con el proceso; para producción haría falta una tabla con
# UNIQUE(votante_id, objetivo_id) y una FK real de identidad.
_votos_registrados: set[tuple[str, int, int]] = set()


def _ya_registro(accion: str, objetivo_id: int, votante_id: int | None) -> bool:
    """True si ese votante ya registró esa acción. Votantes anónimos no se
    deduplican: no hay con qué distinguir a dos personas distintas."""
    if votante_id is None:
        return False
    clave = (accion, int(objetivo_id), int(votante_id))
    if clave in _votos_registrados:
        return True
    _votos_registrados.add(clave)
    return False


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
    votante_id: int | None = None,
) -> dict:
    """Valida o desmiente un reporte y ajusta la reputación del autor.

    Los incrementos son `UPDATE ... SET x = x + 1` (atómicos en BD) y el mismo
    votante no puede contar dos veces mientras el proceso siga vivo.
    """
    reporte = await session.get(ReporteComunitario, reporte_id)
    if reporte is None:
        raise ValueError(f"El reporte {reporte_id} no existe.")

    duplicado = _ya_registro("confirmar", reporte_id, votante_id)
    if not duplicado:
        if es_valido:
            valores = {
                "votos_positivos": ReporteComunitario.votos_positivos + 1,
                "confiabilidad_score": ReporteComunitario.confiabilidad_score + 1.0,
            }
        else:
            valores = {
                "votos_negativos": ReporteComunitario.votos_negativos + 1,
                "confiabilidad_score": ReporteComunitario.confiabilidad_score - 1.5,
            }
        await session.execute(
            update(ReporteComunitario)
            .where(ReporteComunitario.id == reporte_id)
            .values(**valores)
            .execution_options(synchronize_session="fetch")
        )

        if es_valido and reporte.usuario_id is not None:
            await session.execute(
                update(UsuarioSocial)
                .where(UsuarioSocial.id == reporte.usuario_id)
                .values(reportes_confirmados=UsuarioSocial.reportes_confirmados + 1)
                .execution_options(synchronize_session="fetch")
            )
            usuario = await session.get(UsuarioSocial, reporte.usuario_id)
            if usuario is not None:
                await session.refresh(usuario)
                usuario.reputacion = _reputacion(
                    usuario.reportes_confirmados, usuario.reportes_totales
                )

    await session.refresh(reporte)
    return {
        "id": reporte.id,
        "confiabilidad_score": reporte.confiabilidad_score,
        "votos_positivos": reporte.votos_positivos,
        "votos_negativos": reporte.votos_negativos,
        "duplicado": duplicado,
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


async def revertir_pesos_expirados(
    session: AsyncSession,
    radio_metros: float = RADIO_AFECTACION_METROS,
) -> int:
    """Recalcula los pesos elevados por reportes que ya caducaron.

    No añade columnas ni migraciones: reconstruye el valor esperado desde las
    dos fuentes que escriben `tramos.peso_dinamico`:

      * último `reportes_trafico.factor_velocidad` del tramo (o 1.0);
      * máximo factor de los `reportes_comunitarios` todavía vigentes que
        afectan al tramo (o 1.0).

    Devuelve cuántos tramos se corrigieron para que el router recargue el
    grafo en RAM. Sin esta función un reporte de "tranca" degradaba la vía
    para siempre aunque el evento desapareciera del feed a los 120 min.
    """
    elevados = (
        await session.execute(
            select(Tramo.id, Tramo.peso_dinamico).where(Tramo.peso_dinamico > 1.0)
        )
    ).all()
    if not elevados:
        return 0

    ids = [fila.id for fila in elevados]

    # Base de tráfico: el factor más reciente registrado para cada tramo.
    historial = (
        await session.execute(
            select(ReporteTrafico.tramo_id, ReporteTrafico.factor_velocidad)
            .where(ReporteTrafico.tramo_id.in_(ids))
            .order_by(ReporteTrafico.fecha_hora.desc())
        )
    ).all()
    base: dict[int, float] = {}
    for tramo_id, factor in historial:
        base.setdefault(int(tramo_id), float(factor))

    # Aporte social: solo reportes activos que sigan afectando al tramo.
    aporte: dict[int, float] = {}
    for tipo, factor in FACTOR_POR_TIPO.items():
        if factor <= 1.0:
            continue
        filas = (
            await session.execute(
                select(Tramo.id)
                .join(
                    ReporteComunitario,
                    func.ST_DWithin(
                        func.Geography(Tramo.geom),
                        func.Geography(ReporteComunitario.geom),
                        radio_metros,
                    ),
                )
                .where(ReporteComunitario.tipo_alerta == tipo)
                .where(ReporteComunitario.expira_en > func.now())
                .where(Tramo.id.in_(ids))
            )
        ).all()
        for (tramo_id,) in filas:
            clave = int(tramo_id)
            aporte[clave] = max(aporte.get(clave, 1.0), float(factor))

    corregidos = 0
    for fila in elevados:
        tramo_id = int(fila.id)
        objetivo = max(base.get(tramo_id, 1.0), aporte.get(tramo_id, 1.0))
        if float(fila.peso_dinamico) > objetivo + 1e-9:
            await session.execute(
                update(Tramo)
                .where(Tramo.id == tramo_id)
                .values(peso_dinamico=objetivo)
            )
            corregidos += 1
    return corregidos


# ---------------------------------------------------------------------------
# Solicitudes de parada / línea (peticiones ciudadanas)
# ---------------------------------------------------------------------------

ESTADOS_SOLICITUD = ("PENDIENTE", "APROBADA", "RECHAZADA")

# Umbrales por defecto del "nacimiento" ciudadano. El router los toma de
# config.settings para poder ajustarlos sin tocar el código.
APOYOS_PARA_NACER = 5
DIAS_PARA_NACER = 14
RADIO_AGRUPACION_METROS = 300.0
RADIO_RIESGO_METROS = 250.0

_CONSULTA_SOLICITUD = select(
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
)


def _haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Distancia en metros entre dos coordenadas (para agrupar focos)."""
    radio_tierra = 6_371_000.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = (
        math.sin(dphi / 2) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2) ** 2
    )
    return 2 * radio_tierra * math.asin(math.sqrt(a))


def _evaluar_nacimiento(
    apoyos: int | None,
    creado_en: dt.datetime | str | None,
    ahora: dt.datetime | None = None,
    apoyos_objetivo: int = APOYOS_PARA_NACER,
    dias_objetivo: int = DIAS_PARA_NACER,
) -> dict:
    """
    Calcula el progreso de una solicitud hacia su "nacimiento".

    Una solicitud nace cuando alcanza los apoyos objetivo o cuando cumple
    los días objetivo, lo que ocurra primero.
    """
    ahora = ahora or dt.datetime.now(dt.timezone.utc)
    if isinstance(creado_en, str):
        try:
            creado = dt.datetime.fromisoformat(creado_en)
        except ValueError:
            creado = None
    else:
        creado = creado_en
    if creado is not None and creado.tzinfo is None:
        creado = creado.replace(tzinfo=dt.timezone.utc)

    dias = 0.0
    if creado is not None:
        dias = max(0.0, (ahora - creado).total_seconds() / 86400.0)

    apoyos = int(apoyos or 0)
    objetivo_apoyos = max(1, int(apoyos_objetivo))
    objetivo_dias = max(1, int(dias_objetivo))
    nace_por_apoyos = apoyos >= objetivo_apoyos
    nace_por_tiempo = dias >= objetivo_dias

    return {
        "apoyos_objetivo": objetivo_apoyos,
        "dias_objetivo": objetivo_dias,
        "apoyos_faltantes": max(0, objetivo_apoyos - apoyos),
        "dias_transcurridos": int(dias),
        "dias_faltantes": max(0, int(math.ceil(objetivo_dias - dias))),
        "progreso_apoyos": round(min(1.0, apoyos / objetivo_apoyos), 3),
        "progreso_tiempo": round(min(1.0, dias / objetivo_dias), 3),
        "puede_nacer": nace_por_apoyos or nace_por_tiempo,
        "motivo_nacimiento": (
            "APOYOS" if nace_por_apoyos else ("TIEMPO" if nace_por_tiempo else None)
        ),
    }


def _serializar_solicitud(
    fila,
    ahora: dt.datetime | None = None,
    apoyos_objetivo: int = APOYOS_PARA_NACER,
    dias_objetivo: int = DIAS_PARA_NACER,
    zona_riesgo: dict | None = None,
) -> dict:
    id_, texto, linea, referencia, lat, lon, radio, estado, alias, apoyos, creado = fila
    datos = {
        "id": id_,
        "texto": texto,
        "linea_deseada": linea,
        "referencia": referencia,
        "lat": float(lat) if lat is not None else None,
        "lon": float(lon) if lon is not None else None,
        "radio_metros": float(radio) if radio is not None else 400.0,
        "estado": estado,
        "alias": alias,
        "apoyos": int(apoyos or 0),
        "creado_en": creado.isoformat() if creado else None,
    }
    datos.update(
        _evaluar_nacimiento(
            datos["apoyos"], creado, ahora, apoyos_objetivo, dias_objetivo
        )
    )
    datos["zona_riesgo"] = zona_riesgo
    return datos


async def _zona_riesgo_cercana(
    session: AsyncSession,
    lat: float | None,
    lon: float | None,
    radio_metros: float = RADIO_RIESGO_METROS,
) -> dict | None:
    """
    Devuelve la zona de cuidado más cercana a un punto (incluye el caso de
    estar dentro del polígono). `None` si el punto está lejos de toda zona.
    """
    if lat is None or lon is None:
        return None

    punto = func.ST_SetSRID(func.ST_MakePoint(lon, lat), 4326)
    distancia = func.ST_Distance(
        func.Geography(ZonaPrecaucion.geom), func.Geography(punto)
    )
    fila = (
        await session.execute(
            select(
                ZonaPrecaucion.id,
                ZonaPrecaucion.nombre,
                ZonaPrecaucion.tipo_riesgo,
                ZonaPrecaucion.nivel_peligro,
                distancia.label("distancia_m"),
            )
            .where(
                func.ST_DWithin(
                    func.Geography(ZonaPrecaucion.geom),
                    func.Geography(punto),
                    float(radio_metros),
                )
            )
            .order_by(distancia)
            .limit(1)
        )
    ).first()
    if fila is None:
        return None
    return {
        "id": fila.id,
        "nombre": fila.nombre,
        "tipo_riesgo": fila.tipo_riesgo,
        "nivel_peligro": fila.nivel_peligro,
        "distancia_metros": round(float(fila.distancia_m), 1),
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
    apoyos_objetivo: int = APOYOS_PARA_NACER,
    dias_objetivo: int = DIAS_PARA_NACER,
    radio_riesgo_metros: float = RADIO_RIESGO_METROS,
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

    zona = await _zona_riesgo_cercana(session, lat, lon, radio_riesgo_metros)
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
        ),
        apoyos_objetivo=apoyos_objetivo,
        dias_objetivo=dias_objetivo,
        zona_riesgo=zona,
    )


async def listar_solicitudes_parada(
    session: AsyncSession,
    estado: str | None = None,
    limite: int = 50,
    apoyos_objetivo: int = APOYOS_PARA_NACER,
    dias_objetivo: int = DIAS_PARA_NACER,
    incluir_riesgo: bool = True,
    radio_riesgo_metros: float = RADIO_RIESGO_METROS,
) -> List[dict]:
    """Lista las peticiones ciudadanas, más recientes primero."""
    consulta = _CONSULTA_SOLICITUD.order_by(SolicitudParada.creado_en.desc())
    if estado is not None:
        consulta = consulta.where(SolicitudParada.estado == estado)

    filas = await session.execute(consulta.limit(limite))
    resultado: List[dict] = []
    for fila in filas.all():
        zona = None
        if incluir_riesgo:
            zona = await _zona_riesgo_cercana(
                session, fila.lat, fila.lon, radio_riesgo_metros
            )
        resultado.append(
            _serializar_solicitud(
                fila,
                apoyos_objetivo=apoyos_objetivo,
                dias_objetivo=dias_objetivo,
                zona_riesgo=zona,
            )
        )
    return resultado


async def apoyar_solicitud(
    session: AsyncSession,
    solicitud_id: int,
    apoyos_objetivo: int = APOYOS_PARA_NACER,
    dias_objetivo: int = DIAS_PARA_NACER,
    votante_id: int | None = None,
) -> dict | None:
    """Suma un apoyo ciudadano a una solicitud; `None` si no existe.

    Incremento atómico en BD y un apoyo como máximo por votante identificado
    mientras el proceso esté vivo (sin tablas nuevas).
    """
    solicitud = await session.get(SolicitudParada, solicitud_id)
    if solicitud is None:
        return None

    duplicado = _ya_registro("apoyar", solicitud_id, votante_id)
    if not duplicado:
        await session.execute(
            update(SolicitudParada)
            .where(SolicitudParada.id == solicitud_id)
            .values(apoyos=SolicitudParada.apoyos + 1)
            .execution_options(synchronize_session="fetch")
        )
        await session.refresh(solicitud)

    progreso = _evaluar_nacimiento(
        solicitud.apoyos, solicitud.creado_en, None, apoyos_objetivo, dias_objetivo
    )
    return {
        "id": solicitud.id,
        "apoyos": solicitud.apoyos,
        "estado": solicitud.estado,
        **progreso,
        "duplicado": duplicado,
    }


# ---------------------------------------------------------------------------
# Nacimiento de paradas/rutas y mapa de calor ciudadano
# ---------------------------------------------------------------------------

def _nombre_parada(solicitud: SolicitudParada) -> str:
    """Nombre legible para la parada que nace de una solicitud ciudadana."""
    etiqueta = (
        solicitud.referencia
        or solicitud.linea_deseada
        or solicitud.texto
        or "petición ciudadana"
    ).strip()
    if len(etiqueta) > 120:
        etiqueta = etiqueta[:117].rstrip() + "..."
    return f"Parada ciudadana · {etiqueta}"


async def nacer_solicitud(
    session: AsyncSession,
    solicitud_id: int,
    apoyos_objetivo: int = APOYOS_PARA_NACER,
    dias_objetivo: int = DIAS_PARA_NACER,
    radio_riesgo_metros: float = RADIO_RIESGO_METROS,
) -> dict | None:
    """
    Materializa una solicitud si ya cumplió su umbral de apoyos o de tiempo.

    * Con coordenadas: crea una parada flexible (`nodos_flexibles`).
    * Sin coordenadas (propuesta de línea): marca la solicitud como APROBADA.

    Es idempotente: una solicitud ya procesada no vuelve a nacer.
    """
    solicitud = await session.get(SolicitudParada, solicitud_id)
    if solicitud is None:
        return None

    fila = (
        await session.execute(
            _CONSULTA_SOLICITUD.where(SolicitudParada.id == solicitud_id)
        )
    ).first()
    if fila is None:
        return None

    lat = float(fila.lat) if fila.lat is not None else None
    lon = float(fila.lon) if fila.lon is not None else None
    zona = await _zona_riesgo_cercana(session, lat, lon, radio_riesgo_metros)
    datos = _serializar_solicitud(
        fila,
        apoyos_objetivo=apoyos_objetivo,
        dias_objetivo=dias_objetivo,
        zona_riesgo=zona,
    )

    if datos["estado"] != "PENDIENTE":
        return {
            **datos,
            "nacida": False,
            "motivo": "YA_PROCESADA",
            "tipo_nacimiento": None,
            "nodo_flexible_id": None,
            "nombre": None,
        }

    if not datos["puede_nacer"]:
        return {
            **datos,
            "nacida": False,
            "motivo": "UMBRAL_NO_ALCANZADO",
            "tipo_nacimiento": None,
            "nodo_flexible_id": None,
            "nombre": None,
        }

    # Reclamo atómico: solo una petición puede pasar de PENDIENTE a APROBADA.
    # Antes se comprobaba el estado y después se insertaba la parada, así que
    # dos llamadas concurrentes podían crear dos nodos flexibles idénticos.
    reclamada = await session.execute(
        update(SolicitudParada)
        .where(SolicitudParada.id == solicitud_id)
        .where(SolicitudParada.estado == "PENDIENTE")
        .values(estado="APROBADA")
        .execution_options(synchronize_session="fetch")
    )
    if int(reclamada.rowcount or 0) == 0:
        return {
            **datos,
            "estado": "APROBADA",
            "nacida": False,
            "motivo": "YA_PROCESADA",
            "tipo_nacimiento": None,
            "nodo_flexible_id": None,
            "nombre": None,
        }

    tipo = "RUTA"
    nodo_id = None
    nombre = None
    if lat is not None and lon is not None:
        tipo = "PARADA"
        nombre = _nombre_parada(solicitud)
        flexible = NodoFlexible(
            nombre=nombre,
            geom=f"SRID=4326;POINT({lon} {lat})",
            reportado_por=solicitud.alias or "comunidad",
        )
        session.add(flexible)
        await session.flush()
        nodo_id = flexible.id

    # El estado ya quedó APROBADA en el reclamo atómico de arriba.
    await session.flush()

    return {
        **datos,
        "estado": "APROBADA",
        "nacida": True,
        "motivo": datos["motivo_nacimiento"],
        "tipo_nacimiento": tipo,
        "nodo_flexible_id": nodo_id,
        "nombre": nombre,
    }


async def procesar_nacimientos(
    session: AsyncSession,
    apoyos_objetivo: int = APOYOS_PARA_NACER,
    dias_objetivo: int = DIAS_PARA_NACER,
    limite: int = 200,
    radio_riesgo_metros: float = RADIO_RIESGO_METROS,
) -> dict:
    """
    Revisa las solicitudes pendientes y hace nacer las que ya cumplieron su
    umbral. Se llama al abrir el panel de alertas y desde el botón manual.
    """
    pendientes = await listar_solicitudes_parada(
        session,
        estado="PENDIENTE",
        limite=limite,
        apoyos_objetivo=apoyos_objetivo,
        dias_objetivo=dias_objetivo,
        incluir_riesgo=False,
    )
    nacidas: List[dict] = []
    for solicitud in pendientes:
        if not solicitud["puede_nacer"]:
            continue
        resultado = await nacer_solicitud(
            session,
            solicitud["id"],
            apoyos_objetivo=apoyos_objetivo,
            dias_objetivo=dias_objetivo,
            radio_riesgo_metros=radio_riesgo_metros,
        )
        if resultado is not None and resultado["nacida"]:
            nacidas.append(resultado)

    return {
        "evaluadas": len(pendientes),
        "nacidas": nacidas,
        "umbral_apoyos": int(apoyos_objetivo),
        "umbral_dias": int(dias_objetivo),
    }


def _agrupar_focos(
    solicitudes: List[dict],
    radio_metros: float = RADIO_AGRUPACION_METROS,
) -> List[dict]:
    """
    Agrupa solicitudes cercanas en focos de calor (distancia al centroide
    ponderada por apoyos). Función pura para poder probarla sin base de datos.
    """
    focos: List[dict] = []
    ordenadas = sorted(
        solicitudes,
        key=lambda s: (int(s.get("apoyos") or 0), s.get("creado_en") or ""),
        reverse=True,
    )
    for solicitud in ordenadas:
        lat, lon = solicitud.get("lat"), solicitud.get("lon")
        if lat is None or lon is None:
            continue
        peso = 1.0 + max(0, int(solicitud.get("apoyos") or 0))
        destino = None
        for foco in focos:
            if _haversine_m(lat, lon, foco["lat"], foco["lon"]) <= radio_metros:
                destino = foco
                break

        if destino is None:
            focos.append(
                {
                    "lat": float(lat),
                    "lon": float(lon),
                    "peso": peso,
                    "total_solicitudes": 1,
                    "apoyos": int(solicitud.get("apoyos") or 0),
                    "ids": [solicitud["id"]],
                    "puede_nacer": bool(solicitud.get("puede_nacer")),
                    "solicitud_nacible_id": (
                        solicitud["id"] if solicitud.get("puede_nacer") else None
                    ),
                }
            )
            continue

        total = destino["peso"] + peso
        destino["lat"] = (destino["lat"] * destino["peso"] + lat * peso) / total
        destino["lon"] = (destino["lon"] * destino["peso"] + lon * peso) / total
        destino["peso"] = total
        destino["total_solicitudes"] += 1
        destino["apoyos"] += int(solicitud.get("apoyos") or 0)
        destino["ids"].append(solicitud["id"])
        destino["puede_nacer"] = destino["puede_nacer"] or bool(
            solicitud.get("puede_nacer")
        )
        if solicitud.get("puede_nacer") and destino["solicitud_nacible_id"] is None:
            destino["solicitud_nacible_id"] = solicitud["id"]

    return focos


async def mapa_calor_paradas(
    session: AsyncSession,
    apoyos_objetivo: int = APOYOS_PARA_NACER,
    dias_objetivo: int = DIAS_PARA_NACER,
    radio_agrupacion_metros: float = RADIO_AGRUPACION_METROS,
    limite: int = 200,
    radio_riesgo_metros: float = RADIO_RIESGO_METROS,
) -> dict:
    """
    Devuelve los focos donde la comunidad está pidiendo paradas. El frontend
    los pinta como capa de calor por debajo de las zonas de precaución.
    """
    solicitudes = await listar_solicitudes_parada(
        session,
        estado="PENDIENTE",
        limite=limite,
        apoyos_objetivo=apoyos_objetivo,
        dias_objetivo=dias_objetivo,
        incluir_riesgo=False,
    )
    con_coordenadas = [
        s for s in solicitudes if s["lat"] is not None and s["lon"] is not None
    ]
    focos = _agrupar_focos(con_coordenadas, radio_agrupacion_metros)

    for foco in focos:
        zona = await _zona_riesgo_cercana(
            session, foco["lat"], foco["lon"], radio_riesgo_metros
        )
        foco["zona_riesgo"] = zona
        foco["en_zona_riesgo"] = zona is not None
        # Intensidad 0..1: 1.0 al alcanzar los apoyos necesarios.
        foco["nivel"] = round(
            min(
                1.0,
                0.15
                + 0.85 * (foco["peso"] - 1.0) / max(1.0, float(apoyos_objetivo)),
            ),
            3,
        )
        foco["radio_metros"] = round(
            min(
                600.0,
                140.0 + foco["total_solicitudes"] * 35 + foco["apoyos"] * 12,
            ),
            1,
        )
        foco["peso"] = round(foco["peso"], 2)

    focos.sort(key=lambda f: f["peso"], reverse=True)
    return {
        "focos": focos,
        "total_solicitudes": len(con_coordenadas),
        "umbral_apoyos": int(apoyos_objetivo),
        "umbral_dias": int(dias_objetivo),
        "radio_agrupacion_metros": float(radio_agrupacion_metros),
    }
