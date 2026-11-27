"""
api/schemas.py

Responsabilidad ÚNICA: definir los contratos (Pydantic) de entrada y
salida de la API REST. No contiene lógica de negocio.
"""

from __future__ import annotations

from typing import List, Optional

from pydantic import BaseModel, Field


# ---------------------------------------------------------------------------
# POST /calcular-ruta
# ---------------------------------------------------------------------------

class CalcularRutaRequest(BaseModel):
    origen_id: int = Field(..., description="Id del nodo de partida.")
    destino_id: int = Field(..., description="Id del nodo de llegada.")
    usuario_id: Optional[int] = Field(
        default=None,
        description="Si se provee, la consulta se registra en historial_consultas.",
    )
    preferencia_seguridad: bool = Field(
        default=False,
        description=(
            "False = 'Ruta Más Rápida' (solo tiempo). "
            "True = 'Ruta Más Segura' (penaliza zonas de riesgo, ver core/riesgo.py)."
        ),
    )
    waypoints: List[int] = Field(
        default_factory=list,
        description=(
            "Nodos intermedios por los que debe pasar la ruta, EN ORDEN. "
            "Permite enrutado multinodo: origen -> wp1 -> wp2 -> ... -> destino."
        ),
    )


class CalcularRutaResponse(BaseModel):
    encontrada: bool
    origen_id: int
    destino_id: int
    distancia_total_min: Optional[float]
    nodos_ruta: List[int]
    modos_ruta: List[str]
    nodos_explorados: int
    tiempo_respuesta_ms: float
    # --- Enriquecimiento "Venezuela" (Fase Maracaibo / GUI) ---
    tramos_ruta: List["TramoRutaOut"] = Field(
        default_factory=list,
        description="Segmentos de la ruta con geometría, línea y tarifa (para dibujar en el mapa).",
    )
    tarifa_total_bolivares: Optional[float] = Field(
        default=None,
        description="Total en Bs: US$ 0,50 por abordaje de transporte público.",
    )
    tarifa_total_usd: float = Field(
        default=0.0,
        description="Total en USD: US$ 0,50 por abordaje (tarifa legal de Maracaibo).",
    )
    abordajes: int = Field(
        default=0,
        description="Cantidad de abordajes de bus; con Pase Libre el coste es Bs 0.",
    )
    # --- Seguridad vial ---
    perfil: str = Field(default="rapida", description="'rapida' | 'segura'.")
    nivel_riesgo_max: int = Field(default=1, description="Peor nivel de riesgo 1..5 en la ruta.")
    advertencias: List[str] = Field(
        default_factory=list,
        description="Avisos preventivos de seguridad sobre la ruta elegida.",
    )
    waypoints: List[int] = Field(
        default_factory=list,
        description="Nodos intermedios por los que pasó la ruta, en orden.",
    )


class TramoRutaOut(BaseModel):
    tramo_id: int
    modo: str
    linea_id: Optional[int] = None
    linea_nombre: Optional[str] = None
    tarifa_bolivares: Optional[float] = None
    tarifa_usd: float = 0.0
    nivel_riesgo_peatonal: int = 1
    nivel_peligro_zona: int = 0
    pavimentado: bool = True
    # Datos de la arista, necesarios para construir la guía paso a paso
    # (distancias, tiempos y nombres de las paradas de subida/bajada).
    origen_id: Optional[int] = Field(
        default=None, description="Nodo donde empieza el tramo."
    )
    destino_id: Optional[int] = Field(
        default=None, description="Nodo donde termina el tramo."
    )
    distancia_metros: Optional[float] = Field(
        default=None, description="Longitud del tramo en metros."
    )
    tiempo_base_min: Optional[float] = Field(
        default=None, description="Tiempo base del tramo en minutos."
    )
    coords: List[List[float]] = Field(
        default_factory=list,
        description="Polilínea del segmento como lista de [lat, lon].",
    )


# ---------------------------------------------------------------------------
# POST /actualizar-trafico
# ---------------------------------------------------------------------------

class ActualizarTraficoRequest(BaseModel):
    tramo_id: int = Field(..., description="Id del tramo afectado.")
    nivel_congestion: float = Field(
        ..., ge=0.0, le=1.0, description="0.0 = fluido, 1.0 = colapsado."
    )
    clima: str = Field(..., description="Ej: 'despejado', 'lluvia', 'tormenta', 'nieve'.")


class ActualizarTraficoResponse(BaseModel):
    tramo_id: int
    peso_dinamico_actualizado: float
    grafo_recargado: bool


# ---------------------------------------------------------------------------
# GET /nodo-cercano
# ---------------------------------------------------------------------------

class NodoCercanoResponse(BaseModel):
    id: int
    nombre: str
    tipo: str
    lat: float
    lon: float
    distancia_metros: float


class LugarBasicoOut(BaseModel):
    """Punto de interés del catálogo, sin consultar paradas (para el mapa)."""

    id: str
    nombre: str
    tipo: str
    categoria: str
    lat: float
    lon: float
    alias: List[str] = Field(default_factory=list)
    referencia: Optional[str] = None


class LugarOut(LugarBasicoOut):
    """Lugar cotidiano (URU, Sabaneta…) relacionado con paradas reales."""

    distancia_metros: Optional[float] = Field(
        default=None,
        description="Distancia del usuario al lugar, si se envió lat/lon.",
    )
    paradas: List[NodoCercanoResponse] = Field(
        default_factory=list,
        description=(
            "Paradas reales más cercanas al lugar, de la más próxima a la más "
            "lejana. La primera es la 'parada sugerida' para bajarse."
        ),
    )


# ---------------------------------------------------------------------------
# Catastro (GUI)
# ---------------------------------------------------------------------------

class NodoOut(BaseModel):
    id: int
    nombre: str
    tipo: str
    lat: float
    lon: float


class LineaOut(BaseModel):
    id: int
    nombre: str
    tipo: str
    tarifa_bolivares: float


class TramoOut(BaseModel):
    id: int
    origen_id: int
    destino_id: int
    modo: str
    distancia_metros: float
    tiempo_base_min: float
    peso_dinamico: float
    linea_id: Optional[int] = None
    linea_nombre: Optional[str] = None
    nivel_riesgo_peatonal: int = 1
    pavimentado: bool = True
    coords: List[List[float]] = Field(
        default_factory=list,
        description="Polilínea del tramo como lista de [lat, lon].",
    )


class NodoFlexibleRequest(BaseModel):
    nombre: str = Field(..., min_length=3, description="Nombre/descripción de la parada.")
    lat: float = Field(..., ge=-90.0, le=90.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    reportado_por: Optional[str] = Field(
        default=None, description="Identificador opcional del usuario que reporta."
    )


class NodoFlexibleResponse(BaseModel):
    id: int
    nombre: str
    lat: float
    lon: float


# ---------------------------------------------------------------------------
# IA nativa (predicción / estado de red)
# ---------------------------------------------------------------------------

class EstimarTiempoRequest(BaseModel):
    origen_id: int
    destino_id: int
    hora: Optional[int] = Field(default=None, ge=0, le=23)
    dia_semana: Optional[int] = Field(default=None, ge=0, le=6)


class EstimarTiempoResponse(BaseModel):
    encontrada: bool
    origen_id: int
    destino_id: int
    tiempo_base_min: Optional[float]
    factor_estimado: float
    eta_estimada_min: Optional[float]


class EstadoRedResponse(BaseModel):
    grafo: dict
    ahora: dict
    factor_eta_sugerido: float


# ---------------------------------------------------------------------------
# Capa social / seguridad (Fase participativa "TrazoGraph")
# ---------------------------------------------------------------------------

class ZonaPrecaucionOut(BaseModel):
    id: int
    nombre: str
    tipo_riesgo: str
    nivel_peligro: int
    geojson: str


class ZonaPrecaucionRequest(BaseModel):
    nombre: str = Field(..., min_length=3)
    tipo_riesgo: str = Field(
        ...,
        description="ZONA_AISLADA | CALLE_SIN_PAVIMENTO | ILUMINACION_NULA | ZONA_ROJA",
    )
    nivel_peligro: int = Field(..., ge=1, le=5)
    anillo: List[List[float]] = Field(
        ...,
        description="Anillo del polígono como [[lat, lon], ...] (mínimo 4 puntos).",
    )


class ReporteEventoRequest(BaseModel):
    tipo_alerta: str = Field(
        ...,
        description=(
            "PALO_DE_AGUA | INUNDACION_C1 | TRANCA | PARADA_SATURADA | "
            "UNIDAD_EN_CAMINO | RIESGO"
        ),
    )
    lat: float = Field(..., ge=-90.0, le=90.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    descripcion: Optional[str] = Field(default=None, max_length=280)
    usuario_id: Optional[int] = None
    alias: Optional[str] = None


class ReporteEventoResponse(BaseModel):
    id: int
    tipo_alerta: str
    lat: float
    lon: float
    descripcion: Optional[str] = None
    confiabilidad_score: float
    tiempo_vida_min: int
    expira_en: str
    tramos_afectados: int = 0
    grafo_recargado: bool = False


class ReporteFeedOut(BaseModel):
    id: int
    usuario_id: Optional[int] = None
    tipo_alerta: str
    descripcion: Optional[str] = None
    confiabilidad_score: float
    votos_positivos: int
    votos_negativos: int
    expira_en: Optional[str] = None
    lat: float
    lon: float
    distancia_metros: float


class ConfirmarReporteRequest(BaseModel):
    reporte_id: int
    es_valido: bool
    # Identidad opcional para deduplicar el voto en memoria (demo sin auth).
    usuario_id: Optional[int] = None


class ConfirmarReporteResponse(BaseModel):
    id: int
    confiabilidad_score: float
    votos_positivos: int
    votos_negativos: int
    duplicado: bool = False


class PerfilSocialOut(BaseModel):
    usuario_id: int
    alias: Optional[str] = None
    reportes_totales: int
    reportes_confirmados: int
    reputacion: float
    etiqueta: str


class SolicitudParadaRequest(BaseModel):
    texto: str = Field(
        ...,
        min_length=5,
        max_length=500,
        description="Qué necesita el vecino, p. ej. 'Parada de bus en Av. Circunvalación 3'.",
    )
    linea_deseada: Optional[str] = Field(default=None, max_length=120)
    referencia: Optional[str] = Field(default=None, max_length=160)
    lat: Optional[float] = Field(default=None, ge=-90.0, le=90.0)
    lon: Optional[float] = Field(default=None, ge=-180.0, le=180.0)
    radio_metros: float = Field(default=400.0, gt=0, le=5000)
    usuario_id: Optional[int] = None
    alias: Optional[str] = None


class ZonaRiesgoCercana(BaseModel):
    """Zona de cuidado detectada cerca de una solicitud o foco de calor."""

    id: int
    nombre: str
    tipo_riesgo: str
    nivel_peligro: int
    distancia_metros: float


class SolicitudParadaOut(BaseModel):
    id: int
    texto: str
    linea_deseada: Optional[str] = None
    referencia: Optional[str] = None
    lat: Optional[float] = None
    lon: Optional[float] = None
    radio_metros: float
    estado: str
    alias: Optional[str] = None
    apoyos: int
    creado_en: Optional[str] = None

    # Progreso hacia el "nacimiento" de la parada/ruta.
    apoyos_objetivo: int = 5
    dias_objetivo: int = 14
    apoyos_faltantes: int = 0
    dias_transcurridos: int = 0
    dias_faltantes: int = 14
    progreso_apoyos: float = 0.0
    progreso_tiempo: float = 0.0
    puede_nacer: bool = False
    motivo_nacimiento: Optional[str] = None

    # Aviso de seguridad: zona de precaución cercana.
    zona_riesgo: Optional[ZonaRiesgoCercana] = None


class ApoyoSolicitudResponse(BaseModel):
    id: int
    apoyos: int
    estado: str
    duplicado: bool = False

    apoyos_objetivo: int = 5
    dias_objetivo: int = 14
    apoyos_faltantes: int = 0
    dias_transcurridos: int = 0
    dias_faltantes: int = 14
    progreso_apoyos: float = 0.0
    progreso_tiempo: float = 0.0
    puede_nacer: bool = False
    motivo_nacimiento: Optional[str] = None


class FocoCalorParada(BaseModel):
    """Foco del mapa de calor: solicitudes agrupadas en un radio cercano."""

    lat: float
    lon: float
    peso: float
    total_solicitudes: int
    apoyos: int
    ids: List[int]
    nivel: float
    radio_metros: float
    puede_nacer: bool = False
    solicitud_nacible_id: Optional[int] = None
    en_zona_riesgo: bool = False
    zona_riesgo: Optional[ZonaRiesgoCercana] = None


class MapaCalorParadasOut(BaseModel):
    focos: List[FocoCalorParada]
    total_solicitudes: int
    umbral_apoyos: int
    umbral_dias: int
    radio_agrupacion_metros: float


class NacimientoSolicitudOut(BaseModel):
    id: int
    nacida: bool
    motivo: Optional[str] = None
    tipo_nacimiento: Optional[str] = None
    estado: str
    nombre: Optional[str] = None
    nodo_flexible_id: Optional[int] = None
    lat: Optional[float] = None
    lon: Optional[float] = None
    apoyos: int = 0
    apoyos_objetivo: int = 5
    apoyos_faltantes: int = 0
    dias_objetivo: int = 14
    dias_transcurridos: int = 0
    dias_faltantes: int = 14
    zona_riesgo: Optional[ZonaRiesgoCercana] = None


class ProcesarNacimientosOut(BaseModel):
    evaluadas: int
    nacidas: List[NacimientoSolicitudOut]
    umbral_apoyos: int
    umbral_dias: int


# ---------------------------------------------------------------------------
# Asistente conversacional web (Fase 2/3) — sin dependencia de proveedores
# ---------------------------------------------------------------------------

class AsistenteRequest(BaseModel):
    texto: str = Field(
        ...,
        min_length=1,
        max_length=500,
        description="Pregunta o instrucción en lenguaje natural del usuario.",
    )
    origen_id: Optional[int] = Field(
        default=None, description="Nodo de partida (si la intención es 'ruta')."
    )
    destino_id: Optional[int] = Field(
        default=None, description="Nodo de llegada (si la intención es 'ruta')."
    )
    waypoints: List[int] = Field(
        default_factory=list,
        description="Vías/paradas intermedias para el enrutado multinodo.",
    )
    lat: Optional[float] = Field(default=None, ge=-90.0, le=90.0)
    lon: Optional[float] = Field(default=None, ge=-180.0, le=180.0)
    usuario_id: Optional[int] = None
    preferencia_seguridad: bool = False


class FaqItem(BaseModel):
    id: str
    pregunta: str
    respuesta: str


class AsistenteResponse(BaseModel):
    intencion: str = Field(
        ..., description="Intención detectada: ruta | tarifa | seguridad | …"
    )
    respuesta: str = Field(..., description="Texto de respuesta para el usuario.")
    sugerencias: List[str] = Field(
        default_factory=list,
        description="Preguntas de seguimiento sugeridas (chips del widget).",
    )
    datos: dict = Field(
        default_factory=dict,
        description="Datos estructurados opcionales (p. ej. la ruta calculada).",
    )


# ---------------------------------------------------------------------------
# POST /login (acceso de demostración)
# ---------------------------------------------------------------------------

class LoginRequest(BaseModel):
    usuario: str = Field(..., min_length=1, max_length=50)
    contrasena: str = Field(..., min_length=1, max_length=100)


class LoginResponse(BaseModel):
    token: str
    usuario: str
    rol: str


# ---------------------------------------------------------------------------
# Cuentas persistentes de la GUI (POST /cuentas/registro, /cuentas/login,
# PUT /cuentas/perfil). El token de sesión se guarda solo como huella en la BD.
# ---------------------------------------------------------------------------

class CuentaRegistroRequest(BaseModel):
    nombres: str = Field(..., min_length=2, max_length=50)
    apellidos: str = Field(..., min_length=2, max_length=50)
    contrasena: str = Field(..., min_length=4, max_length=60)
    cedula: str = Field(..., min_length=1, max_length=20)
    telefono: str = Field(default="", max_length=20)
    tipo_telefono: str = Field(default="ve", max_length=20)
    correo: str = Field(..., min_length=3, max_length=120)
    palabra: str = Field(..., min_length=4, max_length=120)
    cedula_foto: Optional[str] = Field(default=None, max_length=2_000_000)
    cedula_foto_nombre: Optional[str] = Field(default=None, max_length=255)
    pase: dict = Field(default_factory=dict)


class CuentaLoginRequest(BaseModel):
    usuario: str = Field(..., min_length=1, max_length=120)
    contrasena: str = Field(..., min_length=1, max_length=100)
    # Opcional: el panel interno pide explícitamente 'administrador'. Si se
    # envía y no coincide con el rol real, el ingreso se rechaza.
    rol: Optional[str] = Field(default=None, max_length=20)


class CuentaSalidaRequest(BaseModel):
    token: str = Field(..., min_length=10, max_length=200)


class CuentaActualizarRequest(BaseModel):
    token: str = Field(..., min_length=10, max_length=200)
    usuario: str = Field(..., min_length=1, max_length=120)
    nombres: str = Field(..., min_length=2, max_length=50)
    apellidos: str = Field(..., min_length=2, max_length=50)
    cedula: str = Field(..., min_length=1, max_length=20)
    telefono: str = Field(default="", max_length=20)
    tipo_telefono: str = Field(default="ve", max_length=20)
    correo: str = Field(..., min_length=3, max_length=120)
    palabra: Optional[str] = Field(default=None, max_length=120)
    limpiar_palabra: bool = False
    cedula_foto: Optional[str] = Field(default=None, max_length=2_000_000)
    cedula_foto_nombre: Optional[str] = Field(default=None, max_length=255)
    pase: dict = Field(default_factory=dict)


class AdminAuditoriaResponse(BaseModel):
    """Resumen de entradas, salidas, uso y fallos para el panel interno."""
    generado_en: str
    total_cuentas: int = 0
    total_ingresos: int = 0
    total_fallos: int = 0
    total_salidas: int = 0
    total_rutas: int = 0
    por_evento: dict = Field(default_factory=dict)
    fallos: List[dict] = Field(default_factory=list)
    recientes: List[dict] = Field(default_factory=list)
    entradas: List[dict] = Field(default_factory=list)


class AdminDetalleResponse(BaseModel):
    """Volcado completo (sin secretos) para la vista detallada de auditoría."""
    generado_en: str
    totales: dict = Field(default_factory=dict)
    cuentas: List[dict] = Field(default_factory=list)
    eventos: List[dict] = Field(default_factory=list)
    ingresos: List[dict] = Field(default_factory=list)


class CuentaResponse(BaseModel):
    token: str
    usuario: str
    rol: str = "usuario"
    id: int
    nombres: str
    apellidos: str
    cedula: str
    telefono: str
    tipo_telefono: str
    correo: str
    tiene_palabra: bool
    cedula_foto: Optional[str] = None
    cedula_foto_nombre: Optional[str] = None
    pase: dict = Field(default_factory=dict)


