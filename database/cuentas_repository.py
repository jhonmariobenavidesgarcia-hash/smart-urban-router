"""
database/cuentas_repository.py

Persistencia de las cuentas creadas desde la interfaz web. usa la misma sesión
asíncrona que el resto de la API y ejecuta SQL parametrizado (sin concatenar
datos del usuario en las consultas).
"""

from __future__ import annotations

import json
from typing import Any, Optional

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.engine import RowMapping

_COLUMNAS = """
    id, usuario, contrasena_hash, nombres, apellidos, cedula, telefono,
    tipo_telefono, correo, palabra_hash, cedula_foto, cedula_foto_nombre,
    pase, sesion_token_hash, creado_en, actualizado_en
"""


def _como_dict(fila: Optional[RowMapping]) -> Optional[dict]:
    return dict(fila) if fila is not None else None


async def buscar_por_usuario(
    session: AsyncSession, usuario: str
) -> Optional[dict]:
    resultado = await session.execute(
        text(f"SELECT {_COLUMNAS} FROM cuentas_web WHERE usuario = :usuario"),
        {"usuario": usuario},
    )
    return _como_dict(resultado.mappings().first())


async def crear_cuenta(
    session: AsyncSession,
    *,
    usuario: str,
    contrasena_hash: str,
    nombres: str,
    apellidos: str,
    cedula: str,
    telefono: str,
    tipo_telefono: str,
    correo: str,
    palabra_hash: str,
    cedula_foto: Optional[str],
    cedula_foto_nombre: Optional[str],
    pase: dict,
    token_hash: str,
) -> Optional[dict]:
    """Inserta la cuenta. Devuelve None si el usuario ya existe (ON CONFLICT)."""
    resultado = await session.execute(
        text(f"""
            INSERT INTO cuentas_web (
                usuario, contrasena_hash, nombres, apellidos, cedula, telefono,
                tipo_telefono, correo, palabra_hash, cedula_foto,
                cedula_foto_nombre, pase, sesion_token_hash
            ) VALUES (
                :usuario, :contrasena_hash, :nombres, :apellidos, :cedula,
                :telefono, :tipo_telefono, :correo, :palabra_hash, :cedula_foto,
                :cedula_foto_nombre, CAST(:pase AS jsonb), :token_hash
            )
            ON CONFLICT (usuario) DO NOTHING
            RETURNING {_COLUMNAS}
        """),
        {
            "usuario": usuario,
            "contrasena_hash": contrasena_hash,
            "nombres": nombres,
            "apellidos": apellidos,
            "cedula": cedula,
            "telefono": telefono,
            "tipo_telefono": tipo_telefono,
            "correo": correo,
            "palabra_hash": palabra_hash,
            "cedula_foto": cedula_foto,
            "cedula_foto_nombre": cedula_foto_nombre,
            "pase": json.dumps(pase, ensure_ascii=False),
            "token_hash": token_hash,
        },
    )
    return _como_dict(resultado.mappings().first())


async def renovar_token(
    session: AsyncSession, usuario: str, token_hash: str
) -> Optional[dict]:
    """Guarda la huella del token de la sesión recién iniciada."""
    resultado = await session.execute(
        text(f"""
            UPDATE cuentas_web
               SET sesion_token_hash = :token_hash, actualizado_en = now()
             WHERE usuario = :usuario
            RETURNING {_COLUMNAS}
        """),
        {"usuario": usuario, "token_hash": token_hash},
    )
    return _como_dict(resultado.mappings().first())


async def registrar_inicio_sesion(
    session: AsyncSession,
    *,
    usuario: str,
    cuenta_id: Optional[int],
    ip: Optional[str],
    exito: bool,
    motivo: Optional[str] = None,
) -> None:
    """Escribe un intento de ingreso (correcto o fallido) en la bitácora."""
    await session.execute(
        text("""
            INSERT INTO inicio_sesion (cuenta_id, usuario, ip, exito, motivo)
            VALUES (:cuenta_id, :usuario, :ip, :exito, :motivo)
        """),
        {
            "cuenta_id": cuenta_id,
            "usuario": usuario[:120],
            "ip": (ip or "")[:64] or None,
            "exito": exito,
            "motivo": motivo,
        },
    )


async def actualizar_perfil(
    session: AsyncSession,
    *,
    usuario: str,
    token_hash: str,
    nombres: str,
    apellidos: str,
    cedula: str,
    telefono: str,
    tipo_telefono: str,
    correo: str,
    palabra_hash: Optional[str],
    conservar_palabra: bool,
    cedula_foto: Optional[str],
    cedula_foto_nombre: Optional[str],
    pase: dict,
) -> Optional[dict]:
    """Actualiza datos personales, palabra, foto y pase de una cuenta."""
    palabra_sql = (
        "palabra_hash = :palabra_hash"
        if not conservar_palabra
        else "palabra_hash = cuentas_web.palabra_hash"
    )
    resultado = await session.execute(
        text(f"""
            UPDATE cuentas_web
               SET nombres = :nombres,
                   apellidos = :apellidos,
                   cedula = :cedula,
                   telefono = :telefono,
                   tipo_telefono = :tipo_telefono,
                   correo = :correo,
                   {palabra_sql},
                   cedula_foto = :cedula_foto,
                   cedula_foto_nombre = :cedula_foto_nombre,
                   pase = CAST(:pase AS jsonb),
                   actualizado_en = now()
             WHERE usuario = :usuario AND sesion_token_hash = :token_hash
            RETURNING {_COLUMNAS}
        """),
        {
            "usuario": usuario,
            "token_hash": token_hash,
            "nombres": nombres,
            "apellidos": apellidos,
            "cedula": cedula,
            "telefono": telefono,
            "tipo_telefono": tipo_telefono,
            "correo": correo,
            "palabra_hash": palabra_hash,
            "cedula_foto": cedula_foto,
            "cedula_foto_nombre": cedula_foto_nombre,
            "pase": json.dumps(pase, ensure_ascii=False),
        },
    )
    return _como_dict(resultado.mappings().first())
