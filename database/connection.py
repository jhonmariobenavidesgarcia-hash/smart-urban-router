"""
database/connection.py

Responsabilidad ÚNICA: gestionar la conexión asíncrona a PostgreSQL/PostGIS
(engine, sesiones) y traducir las filas de la tabla `tramos` al formato
`Grafo` que consume el motor D'Esopo-Pape (core/solver.py).

Este módulo NO implementa el algoritmo de rutas ni expone endpoints HTTP;
solo entrega datos.
"""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import AsyncIterator, Optional
from urllib.parse import urlparse, urlunparse

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from config.settings import get_settings
from core.models import Arista, Grafo, ModoTransporte
from core.riesgo import multiplicador_riesgo
from database.orm_models import Linea, Tramo, ZonaPrecaucion

_settings = get_settings()

_HOSTS_LOCALES = {"localhost", "127.0.0.1", "::1", "0.0.0.0"}


def _forzar_tls_si_es_nube(url: str) -> str:
    """
    Si el host no es local y la URL no especifica TLS, agrega `ssl=require`.
    Supabase/Neon/RDS rechazan conexiones sin cifrar; SQLAlchemy traduce ese
    parámetro al argumento `ssl` de asyncpg.
    """
    parseada = urlparse(url)
    host = (parseada.hostname or "").lower()
    consulta = parseada.query.lower()

    if "ssl=" in consulta or "sslmode=" in consulta:
        return url
    if not host or host in _HOSTS_LOCALES:
        return url

    nueva = "ssl=require" + (f"&{parseada.query}" if parseada.query else "")
    return urlunparse(parseada._replace(query=nueva))


def _es_pooler_supabase(url: str) -> bool:
    """
    Detecta el pooler (Supavisor/pgbouncer) de Supabase. La Transaction pooler
    usa el puerto 6543 y NO admite sentencias preparadas con nombre, así que hay
    que desactivar la caché de statements de asyncpg. El Session pooler (5432)
    y la conexión directa se comportan como Postgres normal.
    """
    parseada = urlparse(url)
    host = (parseada.hostname or "").lower()
    return "pooler.supabase" in host or parseada.port == 6543


def _preparar_url_engine(url: str) -> str:
    """
    Devuelve la URL lista para SQLAlchemy: fuerza TLS en nube y, en el pooler,
    añade `prepared_statement_cache_size=0` (parámetro del dialecto asyncpg).
    """
    url = _forzar_tls_si_es_nube(url)
    if _es_pooler_supabase(url) and "prepared_statement_cache_size" not in url:
        separador = "&" if "?" in url else "?"
        url = f"{url}{separador}prepared_statement_cache_size=0"
    return url


# ---------------------------------------------------------------------------
# Engine y fábrica de sesiones (patrón singleton a nivel de módulo)
# ---------------------------------------------------------------------------

try:
    engine: AsyncEngine = create_async_engine(
        _preparar_url_engine(_settings.database_url),
        pool_size=_settings.db_pool_size,
        max_overflow=_settings.db_max_overflow,
        pool_pre_ping=True,  # evita usar conexiones muertas del pool
        echo=False,
        # En el pooler de Supabase (6543) asyncpg debe evitar statements con nombre.
        connect_args=(
            {"statement_cache_size": 0, "timeout": 10}
            if _es_pooler_supabase(_settings.database_url)
            else {"timeout": 10}
        ),
    )

    AsyncSessionLocal: async_sessionmaker[AsyncSession] = async_sessionmaker(
        bind=engine,
        class_=AsyncSession,
        expire_on_commit=False,
        autoflush=False,
    )
except Exception as e:
    print(f"[connection] Error creando engine: {e}")
    # Crear engine dummy que falle gracefully
    engine = create_async_engine(
        "postgresql+asyncpg://dummy:dummy@localhost:5432/dummy",
        pool_size=1,
        max_overflow=0,
    )
    AsyncSessionLocal = async_sessionmaker(
        bind=engine,
        class_=AsyncSession,
        expire_on_commit=False,
        autoflush=False,
    )


@asynccontextmanager
async def get_session() -> AsyncIterator[AsyncSession]:
    """
    Context manager de una sesión async con commit/rollback automático.

    Uso:
        async with get_session() as session:
            resultado = await session.execute(...)
    """
    async with AsyncSessionLocal() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise


async def get_db() -> AsyncIterator[AsyncSession]:
    """Dependencia inyectable para FastAPI: `session: AsyncSession = Depends(get_db)`."""
    async with get_session() as session:
        yield session


# ---------------------------------------------------------------------------
# Carga del grafo completo a RAM para el motor D'Esopo-Pape
# ---------------------------------------------------------------------------

async def cargar_grafo_desde_bd(session: Optional[AsyncSession] = None) -> Grafo:
    """
    Lee la tabla `tramos` completa y construye el `Grafo` en memoria que
    espera `core.solver.DesopoPapeSolver`.

    El peso de cada arista se calcula como:
        peso = tiempo_base_min * peso_dinamico

    donde `peso_dinamico` es ajustado por la capa de IA (ai/dynamic_weights.py)
    en tiempo real según tráfico/clima; por defecto es 1.0 (sin ajuste).

    Args:
        session: sesión async opcional. Si no se provee, se abre y cierra
            una internamente (útil para scripts/tests aislados).

    Returns:
        Grafo: dict {nodo_origen_id: [Arista, ...]}
    """
    if session is not None:
        return await _construir_grafo(session)

    async with get_session() as nueva_sesion:
        return await _construir_grafo(nueva_sesion)


async def _construir_grafo(session: AsyncSession) -> Grafo:
    """Ejecuta la consulta y arma el diccionario de adyacencia."""
    resultado = await session.execute(
        select(Tramo, Linea.nombre)
        .outerjoin(Linea, Linea.id == Tramo.linea_id)
    )
    filas = resultado.all()

    # Nivel de peligro máximo de las zonas_precaucion que cruza cada tramo.
    riesgo_zonas = await _riesgo_por_tramo(session)

    grafo: Grafo = {}
    for tramo, nombre_linea in filas:
        modo = ModoTransporte(tramo.modo)
        nivel_zona = riesgo_zonas.get(tramo.id, 0)
        factor_riesgo = multiplicador_riesgo(
            nivel_riesgo_peatonal=tramo.nivel_riesgo_peatonal,
            nivel_peligro_zona=nivel_zona,
            pavimentado=tramo.pavimentado,
            modo=modo,
            preferencia_seguridad=True,
        )
        arista = Arista(
            destino_id=tramo.destino_id,
            peso=tramo.tiempo_base_min * tramo.peso_dinamico,
            modo=modo,
            tramo_id=tramo.id,
            linea_id=tramo.linea_id,
            nombre_linea=nombre_linea,
            nivel_riesgo_peatonal=tramo.nivel_riesgo_peatonal,
            nivel_peligro_zona=nivel_zona,
            pavimentado=tramo.pavimentado,
            factor_riesgo=factor_riesgo,
        )
        grafo.setdefault(tramo.origen_id, []).append(arista)

    return grafo


async def _riesgo_por_tramo(session: AsyncSession) -> dict[int, int]:
    """{tramo_id: nivel_peligro_max_de_zonas_que_intersecta}, 0 si ninguna."""
    resultado = await session.execute(
        select(
            Tramo.id,
            func.coalesce(func.max(ZonaPrecaucion.nivel_peligro), 0),
        )
        .select_from(Tramo)
        .outerjoin(
            ZonaPrecaucion,
            func.ST_Intersects(Tramo.geom, ZonaPrecaucion.geom),
        )
        .group_by(Tramo.id)
    )
    return {tramo_id: int(nivel or 0) for tramo_id, nivel in resultado.all()}


async def cerrar_conexiones() -> None:
    """Cierra limpiamente el pool de conexiones (llamar en el shutdown de FastAPI)."""
    await engine.dispose()
