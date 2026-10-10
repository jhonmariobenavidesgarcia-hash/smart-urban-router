"""
scripts/aplicar_migraciones.py

Responsabilidad ÚNICA: aplicar los scripts SQL de `database/sql/` en orden
numérico sobre cualquier instancia de PostgreSQL/PostGIS — local (Docker) o
en la nube (Supabase, Neon, RDS, etc.) — dejando registro de lo aplicado.

Diseño:
  * Usa `asyncpg` directamente (no SQLAlchemy) porque debe ejecutar archivos
    completos con varias sentencias SQL en una sola llamada.
  * Crea una tabla `schema_migrations` como bitácora: cada archivo se aplica
    exactamente una vez. Re-ejecutar el script es inocuo.
  * Garantiza `CREATE EXTENSION IF NOT EXISTS postgis` antes del esquema.
  * Detecta host en la nube y fuerza SSL (Supabase lo exige).

Uso:
    python scripts/aplicar_migraciones.py --listar
    python scripts/aplicar_migraciones.py                 # aplica pendientes
    python scripts/aplicar_migraciones.py --forzar        # reaplica todo
    python scripts/aplicar_migraciones.py --reiniciar --si  # borra y recrea

La URL se toma de la variable de entorno DATABASE_URL (o --url).
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from pathlib import Path
from typing import List, Sequence, Tuple
from urllib.parse import urlparse, urlunparse

import asyncpg

SQL_DIR = Path(__file__).resolve().parent.parent / "database" / "sql"

_HOSTS_LOCALES = {"localhost", "127.0.0.1", "::1", "0.0.0.0"}

_BITACORA_DDL = """
CREATE TABLE IF NOT EXISTS schema_migrations (
    archivo     TEXT PRIMARY KEY,
    aplicada_en TIMESTAMPTZ NOT NULL DEFAULT now(),
    duracion_ms DOUBLE PRECISION
)
"""


# ---------------------------------------------------------------------------
# Utilidades de conexión
# ---------------------------------------------------------------------------

def url_para_asyncpg(url: str) -> str:
    """Quita el prefijo de driver de SQLAlchemy (`+asyncpg`) para asyncpg puro."""
    return url.replace("postgresql+asyncpg://", "postgresql://").replace(
        "postgres+asyncpg://", "postgresql://"
    )


def forzar_ssl_si_es_nube(url: str) -> str:
    """
    Si el host no es local y no se especificó `ssl`, agrega `ssl=require`.
    Supabase/Neon/RDS rechazan conexiones sin TLS.
    """
    parseada = urlparse(url)
    host = (parseada.hostname or "").lower()

    consulta = parseada.query.lower()
    if "ssl=" in consulta or "sslmode=" in consulta:
        return url
    if host in _HOSTS_LOCALES or not host:
        return url

    nueva_query = "ssl=require" + (f"&{parseada.query}" if parseada.query else "")
    return urlunparse(parseada._replace(query=nueva_query))


def es_pooler(url: str) -> bool:
    """True si la URL apunta al pooler de Supabase (Transaction, puerto 6543)."""
    parseada = urlparse(url)
    host = (parseada.hostname or "").lower()
    return "pooler.supabase" in host or parseada.port == 6543


def _ocultar_password(url: str) -> str:
    """Para imprimir la URL en logs sin filtrar credenciales."""
    parseada = urlparse(url)
    if not parseada.password:
        return url
    userinfo = f"{parseada.username}:***@"
    return urlunparse(
        parseada._replace(netloc=f"{userinfo}{parseada.hostname}:{parseada.port or ''}")
    )


# ---------------------------------------------------------------------------
# Descubrimiento y aplicación de migraciones
# ---------------------------------------------------------------------------

def listar_archivos() -> List[Path]:
    """Devuelve los `.sql` de `database/sql/` en orden numérico."""
    return sorted(SQL_DIR.glob("*.sql"), key=lambda p: p.name)


async def _ya_aplicadas(conn: asyncpg.Connection) -> set[str]:
    await conn.execute(_BITACORA_DDL)
    filas = await conn.fetch("SELECT archivo FROM schema_migrations")
    return {f["archivo"] for f in filas}


async def aplicar_archivo(conn: asyncpg.Connection, archivo: Path) -> float:
    """Ejecuta un archivo SQL completo en una transacción. Devuelve ms."""
    sql = archivo.read_text(encoding="utf-8")
    import time

    inicio = time.perf_counter()
    async with conn.transaction():
        await conn.execute(sql)
        duracion_ms = round((time.perf_counter() - inicio) * 1000, 2)
        await conn.execute(
            """
            INSERT INTO schema_migrations (archivo, duracion_ms)
            VALUES ($1, $2)
            ON CONFLICT (archivo) DO UPDATE SET
                aplicada_en = now(),
                duracion_ms = EXCLUDED.duracion_ms
            """,
            archivo.name,
            duracion_ms,
        )
    return duracion_ms


async def _asegurar_postgis(conn: asyncpg.Connection) -> None:
    """PostGIS es requisito del esquema (tablas `geom`)."""
    existe = await conn.fetchval(
        "SELECT 1 FROM pg_extension WHERE extname = 'postgis'"
    )
    if existe:
        print("  [ok] PostGIS ya está habilitado.")
        return
    try:
        await conn.execute("CREATE EXTENSION IF NOT EXISTS postgis")
        print("  [ok] Extensión PostGIS creada.")
    except asyncpg.PostgresError as exc:
        print(
            "  [!] No se pudo crear PostGIS automáticamente.\n"
            f"      Motivo: {exc.message}\n"
            "      En Supabase: SQL Editor -> habilitar extensión 'postgis',\n"
            "      o ejecuta: CREATE EXTENSION IF NOT EXISTS postgis;"
        )
        raise


async def _reiniciar(conn: asyncpg.Connection) -> None:
    """Borra TODO el esquema público y recrea la extensión PostGIS."""
    print("  [!] Borrando todas las tablas del esquema público…")
    await conn.execute(
        """
        DO $$ DECLARE r RECORD;
        BEGIN
            FOR r IN (SELECT tablename FROM pg_tables
                      WHERE schemaname = 'public'
                        AND tablename <> 'spatial_ref_sys') LOOP
                EXECUTE 'DROP TABLE IF EXISTS public.' || quote_ident(r.tablename)
                        || ' CASCADE';
            END LOOP;
        END $$
        """
    )
    await conn.execute("DROP TABLE IF EXISTS schema_migrations CASCADE")
    await _asegurar_postgis(conn)


async def ejecutar(
    url: str,
    aplicar_todo: bool = False,
    reiniciar: bool = False,
) -> Tuple[int, int]:
    """Aplica las migraciones pendientes. Devuelve (aplicadas, omitidas)."""
    url = forzar_ssl_si_es_nube(url_para_asyncpg(url))
    archivos = listar_archivos()

    if not archivos:
        print(f"[!] No hay archivos .sql en {SQL_DIR}")
        return 0, 0

    print(f"Conectando a: {_ocultar_password(url)}")
    # El pooler de Supabase no admite sentencias preparadas con nombre.
    kwargs = {"statement_cache_size": 0} if es_pooler(url) else {}
    conn = await asyncpg.connect(url, **kwargs)
    try:
        if reiniciar:
            await _reiniciar(conn)
        else:
            await _asegurar_postgis(conn)

        aplicadas_previas = await _ya_aplicadas(conn)
        print(f"Migraciones encontradas: {len(archivos)}")
        print("-" * 60)

        aplicadas = 0
        omitidas = 0
        for archivo in archivos:
            if archivo.name in aplicadas_previas and not aplicar_todo:
                print(f"  = {archivo.name}  (ya aplicada, omitida)")
                omitidas += 1
                continue
            ms = await aplicar_archivo(conn, archivo)
            print(f"  + {archivo.name}  ({ms:.0f} ms)")
            aplicadas += 1

        print("-" * 60)
        print(f"Listo. Aplicadas: {aplicadas}  ·  Omitidas: {omitidas}")
        return aplicadas, omitidas
    finally:
        await conn.close()


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def construir_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Aplica las migraciones SQL de Smart Urban Router."
    )
    parser.add_argument(
        "--url",
        default=None,
        help="URL de conexión (por defecto: variable DATABASE_URL).",
    )
    parser.add_argument(
        "--listar",
        action="store_true",
        help="Solo lista los archivos de migración, sin conectar.",
    )
    parser.add_argument(
        "--forzar",
        action="store_true",
        help="Reaplica todos los archivos aunque ya estén registrados.",
    )
    parser.add_argument(
        "--reiniciar",
        action="store_true",
        help="BORRA el esquema público y vuelve a empezar (destructivo).",
    )
    parser.add_argument(
        "--si",
        action="store_true",
        help="Confirma explícitamente el uso con --reiniciar.",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = construir_parser().parse_args(argv)

    if args.listar:
        for archivo in listar_archivos():
            print(archivo.name)
        return 0

    if args.reiniciar and not args.si:
        print("Para borrar el esquema añade también --si (confirmación).")
        return 2

    url = args.url
    if not url:
        from dotenv import load_dotenv
        import os

        load_dotenv()
        url = os.getenv("DATABASE_URL", "")
    if not url:
        print("[!] No hay DATABASE_URL ni --url.")
        return 2

    try:
        asyncio.run(
            ejecutar(url, aplicar_todo=args.forzar, reiniciar=args.reiniciar)
        )
    except asyncpg.PostgresError as exc:
        print(f"[!] Error de PostgreSQL: {exc.message}")
        return 1
    except OSError as exc:
        print(f"[!] No se pudo conectar: {exc}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
