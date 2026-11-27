"""
database/inicializacion.py

Garantiza que la tabla canónica `usuarios` exista al arrancar la API, tanto en
PostgreSQL (Render/Supabase) como en SQLite (pruebas). Es idempotente: nunca
borra ni sobrescribe cuentas ya guardadas.
"""

from __future__ import annotations

import logging

from sqlalchemy import text
from sqlalchemy.engine import Engine

logger = logging.getLogger("trazograph.inicializacion")

_DDL_POSTGRES = """
CREATE TABLE IF NOT EXISTS usuarios (
    id                    BIGSERIAL PRIMARY KEY,
    usuario               VARCHAR(120) NOT NULL UNIQUE,
    nombres               VARCHAR(120) NOT NULL,
    apellidos             VARCHAR(120) NOT NULL,
    nombre_completo_norm  VARCHAR(240) NOT NULL,
    cedula                VARCHAR(20) UNIQUE,
    tipo_telefono         VARCHAR(20) NOT NULL DEFAULT 've',
    telefono              VARCHAR(20),
    correo                VARCHAR(160) NOT NULL,
    password_hash         TEXT NOT NULL,
    palabra_activacion    TEXT,
    cedula_foto           TEXT,
    cedula_foto_nombre    VARCHAR(255),
    pase                  JSONB NOT NULL DEFAULT '{}'::jsonb,
    sesion_token_hash     TEXT,
    rol                   VARCHAR(20) NOT NULL DEFAULT 'usuario',
    creado_en             TIMESTAMPTZ NOT NULL DEFAULT now(),
    actualizado_en        TIMESTAMPTZ NOT NULL DEFAULT now()
)
"""

_DDL_SQLITE = """
CREATE TABLE IF NOT EXISTS usuarios (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario               VARCHAR(120) NOT NULL UNIQUE,
    nombres               VARCHAR(120) NOT NULL,
    apellidos             VARCHAR(120) NOT NULL,
    nombre_completo_norm  VARCHAR(240) NOT NULL,
    cedula                VARCHAR(20) UNIQUE,
    tipo_telefono         VARCHAR(20) NOT NULL DEFAULT 've',
    telefono              VARCHAR(20),
    correo                VARCHAR(160) NOT NULL,
    password_hash         TEXT NOT NULL,
    palabra_activacion    TEXT,
    cedula_foto           TEXT,
    cedula_foto_nombre    VARCHAR(255),
    pase                  TEXT NOT NULL DEFAULT '{}',
    sesion_token_hash     TEXT,
    rol                   VARCHAR(20) NOT NULL DEFAULT 'usuario',
    creado_en             TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    actualizado_en        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)
"""

_DDL_AUDITORIA_POSTGRES = """
CREATE TABLE IF NOT EXISTS auditoria_app (
    id         BIGSERIAL PRIMARY KEY,
    cuenta_id  BIGINT REFERENCES usuarios (id) ON DELETE SET NULL,
    usuario    VARCHAR(120),
    evento     VARCHAR(40) NOT NULL,
    detalle    JSONB NOT NULL DEFAULT '{}'::jsonb,
    ip         VARCHAR(64),
    momento    TIMESTAMPTZ NOT NULL DEFAULT now()
)
"""

_DDL_AUDITORIA_SQLITE = """
CREATE TABLE IF NOT EXISTS auditoria_app (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    cuenta_id  INTEGER REFERENCES usuarios (id) ON DELETE SET NULL,
    usuario    VARCHAR(120),
    evento     VARCHAR(40) NOT NULL,
    detalle    TEXT NOT NULL DEFAULT '{}',
    ip         VARCHAR(64),
    momento    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)
"""

_INDICES = (
    "CREATE UNIQUE INDEX IF NOT EXISTS ux_usuarios_nombre_norm "
    "ON usuarios (nombre_completo_norm)",
    "CREATE INDEX IF NOT EXISTS ix_usuarios_correo ON usuarios (lower(correo))",
    "CREATE INDEX IF NOT EXISTS ix_usuarios_rol ON usuarios (rol)",
    "CREATE INDEX IF NOT EXISTS ix_auditoria_app_momento "
    "ON auditoria_app (momento DESC)",
    "CREATE INDEX IF NOT EXISTS ix_auditoria_app_evento ON auditoria_app (evento)",
)


async def asegurar_tabla_usuarios(engine: Engine) -> bool:
    """Crea `usuarios`, su bitácora y sus índices si no existen. Devuelve True si OK."""
    es_sqlite = engine.dialect.name == "sqlite"
    ddl = _DDL_SQLITE if es_sqlite else _DDL_POSTGRES
    ddl_auditoria = (
        _DDL_AUDITORIA_SQLITE if es_sqlite else _DDL_AUDITORIA_POSTGRES
    )
    try:
        async with engine.begin() as conexion:
            await conexion.execute(text(ddl))
            await conexion.execute(text(ddl_auditoria))
            for indice in _INDICES:
                await conexion.execute(text(indice))
        logger.info("startup tabla_usuarios_verificada dialecto=%s", engine.dialect.name)
        return True
    except Exception:
        logger.exception("startup no_se_pudo_crear_tabla_usuarios")
        return False
