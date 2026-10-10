"""
api/routers/social.py

Responsabilidad ÚNICA: exponer la capa participativa "TrazoGraph":
  - GET  /zonas-precaucion   polígonos de cuidado
  - POST /zona-precaucion    registra una zona y propaga su riesgo a tramos
  - POST /reportar-evento    alerta ciudadana (palo de agua, tranca, etc.)
  - GET  /feed-cerca         alertas activas cerca de una ubicación
  - POST /confirmar-reporte  upvote/downvote + reputación
  - GET  /perfil/{id}        reputación del reportero

Cuando un reporte afecta la velocidad (palo de agua, tranca...), se sube el
`peso_dinamico` de los tramos cercanos y se recarga el grafo en RAM para que
el siguiente cálculo de ruta lo esquive automáticamente.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from api.schemas import (
    ApoyoSolicitudResponse,
    ConfirmarReporteRequest,
    ConfirmarReporteResponse,
    PerfilSocialOut,
    ReporteEventoRequest,
    ReporteEventoResponse,
    ReporteFeedOut,
    SolicitudParadaOut,
    SolicitudParadaRequest,
    ZonaPrecaucionOut,
    ZonaPrecaucionRequest,
)
from api.state import graph_cache
from database.connection import cargar_grafo_desde_bd, get_db
from database.social_repository import (
    FACTOR_POR_TIPO,
    VIDA_POR_TIPO,
    aplicar_reporte_a_tramos,
    apoyar_solicitud,
    confirmar_reporte,
    crear_reporte,
    crear_solicitud_parada,
    crear_zona_precaucion,
    feed_cerca,
    listar_solicitudes_parada,
    listar_zonas_precaucion,
    obtener_o_crear_usuario,
    perfil_usuario,
)

router = APIRouter(tags=["social"])

TIPOS_ALERTA = list(VIDA_POR_TIPO.keys())


@router.get("/zonas-precaucion", response_model=list[ZonaPrecaucionOut])
async def zonas_precaucion(session: AsyncSession = Depends(get_db)) -> list[ZonaPrecaucionOut]:
    """Zonas de cuidado con su nivel de peligro (para pintar el mapa)."""
    return [ZonaPrecaucionOut(**zona) for zona in await listar_zonas_precaucion(session)]


@router.post("/zona-precaucion", response_model=ZonaPrecaucionOut, status_code=201)
async def nueva_zona_precaucion(
    payload: ZonaPrecaucionRequest,
    session: AsyncSession = Depends(get_db),
) -> ZonaPrecaucionOut:
    """Registra una zona de cuidado (polígono) reportada por la comunidad."""
    try:
        creada = await crear_zona_precaucion(
            session,
            nombre=payload.nombre,
            tipo_riesgo=payload.tipo_riesgo,
            nivel_peligro=payload.nivel_peligro,
            anillo=payload.anillo,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    await session.commit()

    grafo = await cargar_grafo_desde_bd()
    await graph_cache.set(grafo)

    zonas = await listar_zonas_precaucion(session)
    detalle = next((z for z in zonas if z["id"] == creada["id"]), None)
    if detalle is None:
        return ZonaPrecaucionOut(**creada, geojson="")
    return ZonaPrecaucionOut(**detalle)


@router.post("/reportar-evento", response_model=ReporteEventoResponse, status_code=201)
async def reportar_evento(
    payload: ReporteEventoRequest,
    session: AsyncSession = Depends(get_db),
) -> ReporteEventoResponse:
    """Registra una alerta comunitaria y ajusta el grafo si afecta la vía."""
    if payload.tipo_alerta not in TIPOS_ALERTA:
        raise HTTPException(
            status_code=400,
            detail=f"tipo_alerta inválido. Use uno de: {', '.join(TIPOS_ALERTA)}",
        )

    usuario = await obtener_o_crear_usuario(
        session, payload.usuario_id, payload.alias
    )
    reporte = await crear_reporte(
        session,
        usuario_id=usuario.id,
        tipo_alerta=payload.tipo_alerta,
        lat=payload.lat,
        lon=payload.lon,
        descripcion=payload.descripcion,
    )

    factor = FACTOR_POR_TIPO.get(payload.tipo_alerta, 1.0)
    tramos_afectados = 0
    grafo_recargado = False
    if factor > 1.0:
        tramos_afectados = await aplicar_reporte_a_tramos(
            session, payload.lat, payload.lon, factor
        )
    await session.commit()

    if tramos_afectados > 0:
        grafo = await cargar_grafo_desde_bd()
        await graph_cache.set(grafo)
        grafo_recargado = True

    return ReporteEventoResponse(
        **reporte,
        tramos_afectados=tramos_afectados,
        grafo_recargado=grafo_recargado,
    )


@router.get("/feed-cerca", response_model=list[ReporteFeedOut])
async def feed(
    lat: float,
    lon: float,
    radio_km: float = 3.0,
    session: AsyncSession = Depends(get_db),
) -> list[ReporteFeedOut]:
    """Feed geolocalizado: '¿qué pasa cerca de mí?' (alertas vigentes)."""
    filas = await feed_cerca(session, lat=lat, lon=lon, radio_km=radio_km)
    return [ReporteFeedOut(**fila) for fila in filas]


@router.post("/confirmar-reporte", response_model=ConfirmarReporteResponse)
async def validar_reporte(
    payload: ConfirmarReporteRequest,
    session: AsyncSession = Depends(get_db),
) -> ConfirmarReporteResponse:
    """Confirma o desmiente una alerta (sistema anti-falso-tráfico)."""
    try:
        resultado = await confirmar_reporte(
            session, payload.reporte_id, payload.es_valido
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return ConfirmarReporteResponse(**resultado)


@router.get("/perfil/{usuario_id}", response_model=PerfilSocialOut)
async def ver_perfil(
    usuario_id: int,
    session: AsyncSession = Depends(get_db),
) -> PerfilSocialOut:
    """Reputación del reportero ('Reportero Confiable' a partir de 70%)."""
    return PerfilSocialOut(**await perfil_usuario(session, usuario_id))


@router.post("/solicitar-parada", response_model=SolicitudParadaOut, status_code=201)
async def solicitar_parada(
    payload: SolicitudParadaRequest,
    session: AsyncSession = Depends(get_db),
) -> SolicitudParadaOut:
    """
    Petición ciudadana de parada o línea de bus (p. ej. 'línea para la
    Av. Circunvalación 3'). Queda PENDIENTE para la comunidad/administrador.
    """
    solicitud = await crear_solicitud_parada(
        session,
        texto=payload.texto,
        linea_deseada=payload.linea_deseada,
        referencia=payload.referencia,
        lat=payload.lat,
        lon=payload.lon,
        radio_metros=payload.radio_metros,
        usuario_id=payload.usuario_id,
        alias=payload.alias,
    )
    await session.commit()
    return SolicitudParadaOut(**solicitud)


@router.get("/solicitudes-parada", response_model=list[SolicitudParadaOut])
async def ver_solicitudes_parada(
    estado: str | None = None,
    limite: int = 50,
    session: AsyncSession = Depends(get_db),
) -> list[SolicitudParadaOut]:
    """Lista las peticiones ciudadanas (opcionalmente filtradas por estado)."""
    filas = await listar_solicitudes_parada(session, estado=estado, limite=limite)
    return [SolicitudParadaOut(**fila) for fila in filas]


@router.post("/solicitud-parada/{solicitud_id}/apoyar", response_model=ApoyoSolicitudResponse)
async def apoyar_parada(
    solicitud_id: int,
    session: AsyncSession = Depends(get_db),
) -> ApoyoSolicitudResponse:
    """Suma un apoyo a una solicitud (mide demanda real de la comunidad)."""
    resultado = await apoyar_solicitud(session, solicitud_id)
    if resultado is None:
        raise HTTPException(status_code=404, detail="La solicitud no existe.")
    await session.commit()
    return ApoyoSolicitudResponse(**resultado)
