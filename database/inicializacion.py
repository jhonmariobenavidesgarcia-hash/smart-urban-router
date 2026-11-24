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
    creado_en             TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    actualizado_en        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)
"""

_INDICES = (
    "CREATE UNIQUE INDEX IF NOT EXISTS ux_usuarios_nombre_norm "
    "ON usuarios (nombre_completo_norm)",
    "CREATE INDEX IF NOT EXISTS ix_usuarios_correo ON usuarios (lower(correo))",
)


async def asegurar_tabla_usuarios(engine: Engine) -> bool:
    """Crea `usuarios` y sus índices si no existen. Devuelve True si OK."""
    ddl = _DDL_SQLITE if engine.dialect.name == "sqlite" else _DDL_POSTGRES
    try:
        async with engine.begin() as conexion:
            await conexion.execute(text(ddl))
            for indice in _INDICES:
                await conexion.execute(text(indice))
        logger.info("startup tabla_usuarios_verificada dialecto=%s", engine.dialect.name)
        return True
    except Exception:
        logger.exception("startup no_se_pudo_crear_tabla_usuarios")
        return False
